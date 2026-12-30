import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CopilotClient } from '@microsoft/copilot-sdk';
import { createHosts } from '../ahp.mjs';
import { Companion } from '../companion.mjs';
import { endpointSource } from '../endpoints.mjs';
import { memoryJournal } from '../journal.mjs';
import { Outbox } from '../outbox/store.mjs';
import { serve } from '../server.mjs';
import { clientOptions, Voice } from '../voice.mjs';
import { sampleRate, wave } from '../web/wave.mjs';

const tone = Int16Array.from({ length: sampleRate }, (_, i) => 9000 * Math.sin(2 * Math.PI * 440 * i / sampleRate));
const encoded = async samples => Buffer.from(await wave(samples).arrayBuffer()).toString('base64');
const audio = await encoded(tone.subarray(0, sampleRate / 2));
const intent = { kind: 'tell', target: 'Design', text: 'Check the release' };
// One gray pixel, with single-symbol DC and AC tables.
const jpeg = Buffer.from('ffd8ffdb004300' + '01'.repeat(64) + 'ffc0000b080001000101011100' +
  'ffc400140001' + '00'.repeat(16) + 'ffc400141001' + '00'.repeat(16) + 'ffda0008010100003f003fffd9', 'hex');
const image = jpeg.toString('base64');
const profileRpc = { user: { settings: { get: async () => ({ settings: { telemetry: { value: null } } }) } } };
const privateRpc = {
  remote: { async disable() {} },
  managedSettings: { get: async () => ({ failClosed: false, managedKeys: [] }) },
};

test('voice startup leaves the default and custom login homes and credential store available', async t => {
  const temp = tmpdir();
  const env = { TEMP: temp, TMPDIR: temp };
  t.mock.property(process, 'env', env);
  t.mock.method(CopilotClient.prototype, 'start', async function () {
    const runtime = this.buildRuntimeEnv();
    assert.equal(runtime.COPILOT_HOME, env.COPILOT_HOME);
    assert.notEqual(runtime.COPILOT_DISABLE_KEYTAR, '1');
    assert.equal(this.options.useLoggedInUser, true);
  });
  t.mock.method(CopilotClient.prototype, 'stop', async () => []);
  for (const custom of [false, true]) {
    if (custom) env.COPILOT_HOME = join(temp, 'fixture-login');
    const voice = new Voice();
    try {
      await voice.start();
    } finally {
      await voice.close();
    }
  }
});

test('only an opted-in still and names accompany a clip in a fresh, tool-free Astra session', async () => {
  const voice = new Voice();
  const messages = [], journals = [];
  voice.client = {
    rpc: profileRpc,
    async createSession(options) {
      assert.equal(options.model, 'gpt-6.3-astra');
      assert.deepEqual(options.tools.availableTools, []);
      assert.equal(options.enableConfigDiscovery, false);
      const journal = options.state.createSessionFsProvider();
      journals.push(journal);
      return {
        sessionId: messages.length, rpc: privateRpc,
        async sendAndWait(request) {
          messages.push(request);
          journal.appendFile('events.jsonl', JSON.stringify(request));
          return { data: { content: JSON.stringify(intent) } };
        },
        async disconnect() {},
      };
    },
  };
  const names = ['Fixture name'];
  assert.deepEqual(await voice.interpret({ audio, image, includeNames: true }, names, false), intent);
  await voice.interpret({ audio }, names, true);
  assert.match(messages[0].prompt, /Fixture name/);
  assert.equal(messages[0].attachments[1].mimeType, 'image/jpeg');
  assert.doesNotMatch(messages[1].prompt, /Fixture name/);
  assert.deepEqual(messages[1].attachments, [{ type: 'blob', data: audio, mimeType: 'audio/wav', displayName: 'command.wav' }]);
  assert.notEqual(journals[0], journals[1]);
  assert.ok(journals.every(journal => !journal.exists('events.jsonl')));
  await assert.rejects(voice.interpret({ audio: 'not a wav' }, names), /WAV/);
  assert.equal(messages.length, 2);
});

test('a late interpreter session is cleaned up without uploading after the deadline', async t => {
  const voice = new Voice();
  const creating = Promise.withResolvers(), opened = Promise.withResolvers(), deleted = Promise.withResolvers();
  let uploads = 0;
  voice.client = {
    rpc: profileRpc,
    createSession(options) { options.state.createSessionFsProvider(); creating.resolve(); return opened.promise; },
  };
  const app = new Companion({ voice });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const request = app.act('voice', { revision: 0, audio });
  await creating.promise;
  const failure = assert.rejects(request, /timed out/);
  t.mock.timers.tick(65_001);
  await failure;
  assert.equal(app.busy, false);
  const { preview } = await app.act('type', { revision: 1, text: 'Use typing instead' });
  opened.resolve({
    sessionId: 'late', rpc: privateRpc, async sendAndWait() { uploads++; }, async abort() {}, async disconnect() { deleted.resolve('late'); },
  });
  assert.equal(await deleted.promise, 'late');
  assert.equal(uploads, 0);
  assert.deepEqual(app.view().preview, preview);
});

test('a timed-out SDK wait stops only the private interpreter, with no automatic retry', async () => {
  const voice = new Voice();
  const calls = [];
  voice.client = {
    rpc: profileRpc,
    async createSession(options) {
      options.state.createSessionFsProvider();
      return {
        sessionId: 'interpreter', rpc: privateRpc,
        async sendAndWait() { calls.push('send'); throw new Error('Timeout after 60000ms waiting for session.idle'); },
        async abort() { calls.push('abort'); },
        async disconnect() { calls.push('disconnect'); },
      };
    },
  };
  await assert.rejects(voice.interpret({ audio }, [], false), /timed out/);
  assert.deepEqual(calls, ['send', 'abort', 'disconnect']);
});

test('refused or late session sharing opt-out prevents all media uploads', async t => {
  const voice = new Voice();
  const disabling = Promise.withResolvers(), resume = Promise.withResolvers(), done = Promise.withResolvers();
  let attempts = 0, uploads = 0, disconnected = 0;
  voice.client = {
    rpc: profileRpc,
    async createSession(options) {
      options.state.createSessionFsProvider();
      return {
        rpc: { ...privateRpc, remote: { async disable() {
          if (++attempts === 1) throw new Error('Fixture refusal');
          disabling.resolve();
          await resume.promise;
        } } },
        async sendAndWait() { uploads++; },
        async disconnect() { if (++disconnected === 2) done.resolve(); },
      };
    },
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await assert.rejects(voice.interpret({ audio, image }, [], false), /disable remote session sharing/);
  assert.equal(disconnected, 1);
  const failure = assert.rejects(voice.interpret({ audio, image }, [], false), /timed out/);
  await disabling.promise;
  t.mock.timers.tick(65_001);
  await failure;
  resume.resolve();
  await done.promise;
  assert.equal(uploads, 0);
});

test('environment or enterprise content tracing and unresolved policy stop clips before upload', async t => {
  const voice = new Voice();
  let policy, uploads = 0, disconnected = 0;
  voice.client = {
    rpc: profileRpc,
    async createSession(options) {
      options.state.createSessionFsProvider();
      return {
        rpc: { ...privateRpc, managedSettings: { get: async () => policy } },
        async sendAndWait() { uploads++; },
        async disconnect() { disconnected++; },
      };
    },
  };
  const interpret = () => voice.interpret({ audio, image }, [], false);
  const env = {};
  t.mock.property(process, 'env', env);
  env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT = 'SPAN_ONLY';
  await assert.rejects(interpret(), /content tracing/);
  delete env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT;
  env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT = 'true';
  await assert.rejects(interpret(), /content tracing/);
  assert.equal(disconnected, 0);
  delete env.OTEL_INSTRUMENTATION_GENAI_CAPTURE_MESSAGE_CONTENT;
  for (const telemetry of [{ captureContent: true }, { capture: { responses: true } }]) {
    policy = { failClosed: false, managedKeys: ['telemetry'], settings: { telemetry } };
    await assert.rejects(interpret(), /content tracing/);
  }
  policy = { failClosed: true, managedKeys: [] };
  await assert.rejects(interpret(), /verify Copilot tracing/);
  policy = { failClosed: false, managedKeys: ['telemetry'] };
  await assert.rejects(interpret(), /verify Copilot tracing/);
  assert.equal(disconnected, 4);
  assert.equal(uploads, 0);
});

test('unsupported memory storage blocks upload and failed disconnect still clears the recording', async () => {
  const voice = new Voice();
  let journal, uploads = 0, support = false;
  voice.client = {
    rpc: profileRpc,
    async createSession(options) {
      if (support) journal = options.state.createSessionFsProvider();
      return {
        rpc: privateRpc,
        async sendAndWait(message) {
          uploads++;
          journal.appendFile('events.jsonl', JSON.stringify(message));
          return { data: { content: JSON.stringify(intent) } };
        },
        async disconnect() { if (support) throw new Error('Fixture failure'); },
      };
    },
  };
  await assert.rejects(voice.interpret({ audio, image }, [], false), /in-memory/);
  assert.equal(uploads, 0);
  support = true;
  await assert.rejects(voice.interpret({ audio, image }, [], false), /clear the temporary/);
  assert.equal(uploads, 1);
  assert.equal(journal.exists('events.jsonl'), false);
});

test('publication is local and withdraws exactly the published session before stopping the SDK', async () => {
  const voice = new Voice({ port: 12345, token: 'x'.repeat(32) });
  const cleanup = [];
  let options, published;
  voice.client = {
    createSession: async () => ({ sessionId: 'separate' }),
    async startAhpHost(input) {
      options = input;
      return {
        async publishSession(id) {
          published = id;
          return { sessionId: 'canonical' };
        },
        async unpublishSession(id) { cleanup.push(id); },
        async dispose() { cleanup.push('dispose'); },
      };
    },
    async stop() { cleanup.push('stop'); return []; },
  };
  assert.equal(voice.published, false);
  await voice.publish();
  assert.equal(voice.published, true);
  assert.equal(published, 'separate');
  assert.equal(options.authentication.mode, 'github');
  assert.equal(options.localServer.hostname, '127.0.0.1');
  assert.equal(options.localServer.requireConnectionToken, true);
  assert.equal(options.allowCreatingNewSessions, false);
  assert.equal(options.githubEnvironment, undefined);
  await voice.close();
  assert.deepEqual(cleanup, ['canonical', 'dispose', 'stop']);
  assert.equal(voice.published, false);
});

test('failed withdrawal still stops the listener and SDK and reports incomplete cleanup', async () => {
  const voice = new Voice({ port: 12345, token: 'x'.repeat(32) });
  const cleanup = [];
  voice.client = {
    createSession: async () => ({ sessionId: 'local' }),
    startAhpHost: async () => ({
      publishSession: async sessionId => ({ sessionId }),
      async unpublishSession() { throw new Error('private failure'); },
      async dispose() { cleanup.push('dispose'); },
    }),
    async stop() { cleanup.push('stop'); return []; },
  };
  await voice.publish();
  await assert.rejects(voice.close(), /Could not confirm cleanup/);
  assert.deepEqual(cleanup, ['dispose', 'stop']);
});

async function sdkFixture(t, reply) {
  const requests = [];
  const fixture = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)));
    const text = JSON.stringify(reply);
    const part = { type: 'output_text', text, annotations: [] };
    const item = { id: 'msg_test', type: 'message', role: 'assistant', status: 'completed', content: [part] };
    const response = { id: 'resp_test', object: 'response', model: 'gpt-6.3-astra', status: 'completed', output: [item] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(response));
  });
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  const voice = new Voice({ port: 12345, token: crypto.randomUUID() });
  t.after(async () => {
    fixture.close();
    await voice.close();
  });
  voice.home = await mkdtemp(join(tmpdir(), 'voice-sdk-test-'));
  voice.workspace = join(voice.home, 'workspace');
  await mkdir(voice.workspace);
  const profile = join(voice.home, 'profile');
  await mkdir(profile);
  await writeFile(join(profile, 'settings.json'), JSON.stringify({ remoteExport: true }));
  const isolated = t.mock.property(process, 'env', {
    TEMP: voice.home, TMPDIR: voice.home, SystemRoot: process.env.SystemRoot, COPILOT_DISABLE_KEYTAR: '1',
    USERPROFILE: voice.home, HOME: voice.home, COPILOT_HOME: profile, COPILOT_CACHE_HOME: join(profile, 'cache'),
  });
  const client = new CopilotClient({
    ...clientOptions(voice.workspace),
    github: { token: '', useLoggedInUser: false },
  });
  let target;
  voice.client = {
    get rpc() { return client.rpc; },
    async createSession(options) {
      const session = await client.createSession({
        ...options, model: `fixture/${options.model}`, github: { capi: { enabled: false }, telemetryEnabled: false },
        inference: {
          providers: [{ name: 'fixture', type: 'openai', wireApi: 'responses', transport: 'http',
            baseUrl: `http://127.0.0.1:${fixture.address().port}/v1` }],
          models: [{ provider: 'fixture', id: options.model }],
        },
      });
      if (options.name) target = session;
      return session;
    },
    // Accountless fixture only. Keep the random connection gate and ephemeral loopback listener.
    startAhpHost: options => client.startAhpHost({
      ...options, authentication: { mode: 'none' }, localServer: { ...options.localServer, port: 0 },
    }),
    stop: () => client.stop(),
  };
  await client.start();
  isolated.mock.restore();
  return { voice, client, requests, get target() { return target; } };
}

test('bundled SDK sends native audio to the local fixture with session export off, not the profile setting', async t => {
  const { voice, client, requests } = await sdkFixture(t, intent);
  const exportSetting = async () => (await client.rpc.user.settings.get()).settings.remoteExport.value;
  assert.equal(await exportSetting(), true);
  const { createSession } = voice.client;
  voice.client.createSession = async options => {
    const session = await createSession(options);
    const { remote } = session.rpc;
    t.mock.method(remote, 'enable', () => assert.fail('Unexpected export request'));
    const disabled = t.mock.method(remote, 'disable');
    const send = session.sendAndWait.bind(session);
    session.sendAndWait = async (...args) => {
      assert.equal(disabled.mock.callCount(), 1);
      assert.equal((await remote.getFrontendUrl()).frontendUrl, null);
      return send(...args);
    };
    return session;
  };
  const result = await voice.interpret({ audio }, [], false);
  assert.deepEqual(result, intent);
  assert.equal(await exportSetting(), true);
  const [received] = requests;
  assert.equal(received.tools?.length ?? 0, 0);
  const input = received.input.flatMap(item => item.content).find(part => part.type === 'input_audio');
  assert.ok(input, 'No native input_audio part in the Responses request');
  assert.ok(JSON.stringify(input).includes(audio), 'The WAV changed during delivery');
});

test('profile prompt capture blocks attachments before or during SDK session creation', async t => {
  const { voice, requests } = await sdkFixture(t, intent);
  const profile = join(voice.home, 'profile', 'settings.json');
  const setCapture = prompts => writeFile(profile, JSON.stringify({ telemetry: { capture: { prompts } } }));
  const interpret = () => voice.interpret({ audio, image }, [], false);
  const { createSession } = voice.client;
  const opening = t.mock.method(voice.client, 'createSession', async options => {
    const session = await createSession(options);
    await setCapture(true);
    return session;
  });
  await setCapture(true);
  await assert.rejects(interpret(), /content tracing/);
  assert.equal(opening.mock.callCount(), 0);
  await setCapture(false);
  await assert.rejects(interpret(), /content tracing/);
  assert.equal(opening.mock.callCount(), 1);
  assert.equal(requests.length, 0);
});

test('publishing alongside an existing SDK host exposes only the companion session', async t => {
  const { voice } = await sdkFixture(t, intent);
  const existing = await voice.client.createSession({
    model: 'gpt-6.3-astra', name: 'Existing session', workingDirectory: voice.workspace,
    enableConfigDiscovery: false, state: { createSessionFsProvider: memoryJournal },
  });
  const original = await voice.client.startAhpHost({
    workspace: voice.workspace, localServer: { hostname: '127.0.0.1', requireConnectionToken: true },
    allowCreatingNewSessions: false,
  });
  try {
    const prior = await original.publishSession(existing.sessionId);
    const resources = async host => (await host.listSessions()).sessions.map(session => session.resource);
    const before = await resources(original);
    assert.equal(before.length, 1);
    await voice.publish();
    const published = await resources(voice.publication.host);
    assert.equal(published.length, 1);
    assert.notEqual(published[0], before[0]);
    assert.deepEqual(await resources(original), before);
    await original.unpublishSession(prior.sessionId);
  } finally {
    await original.dispose();
    await existing.disconnect();
  }
});

test('the release API and SDK bound combined media, deliver one still even on discard and leave no disk journal', async t => {
  const reply = { kind: 'cancel', target: '', text: '', ending: 'discard' };
  const { voice, requests } = await sdkFixture(t, reply);
  const host = {
    list: async () => [{ title: 'TPM', id: 'fixture' }],
    review: async () => ({ label: 'Fixture' }),
    send: () => assert.fail('Discard must not reach a chat'),
    async close() {},
  };
  const shortcut = { enabled: false, save(value) { this.enabled = value; } };
  const app = new Companion({ desktop: true, host, voice, shortcut });
  const service = await serve(app);
  t.after(service.close);
  await app.act('connect', { revision: 0 });
  await app.act('prepare', { revision: 1, windowShortcut: true });
  const long = new Int16Array(30 * sampleRate - 1);
  long.set(tone);
  const full = await encoded(long);
  const release = async image => {
    const response = await fetch(`${service.origin}/api`, {
      method: 'POST', headers: { origin: service.origin, authorization: service.authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'release', revision: app.revision, windowHold: true, audio: full, image }),
    });
    return response.json();
  };
  const oversized = Buffer.from(jpeg);
  oversized.writeUInt16BE(1601, oversized.indexOf(Buffer.from('ffc0', 'hex')) + 7);
  assert.match((await release(oversized.toString('base64'))).error, /oversized/);
  assert.match((await release('/9j/2Q==')).error, /Invalid/);
  // Valid JPEG comment segments exercise the wire limits without a camera or an image file.
  const comment = Buffer.alloc(64_002);
  comment.writeUInt32BE(0xfffefa00);
  const frame = count => Buffer.concat([jpeg.subarray(0, 2), ...Array(count).fill(comment), jpeg.subarray(2)]).toString('base64');
  assert.match((await release(frame(37))).error, /Clip too large/);
  assert.match((await release(frame(34))).error, /oversized/);
  assert.equal(requests.length, 0);
  const still = frame(31);
  const { state } = await release(still);
  assert.match(state.notice, /Cancelled/);
  assert.equal(state.preview, undefined);
  assert.equal(requests.length, 1);
  const inputs = requests[0].input.flatMap(item => item.content);
  assert.equal(inputs.filter(part => part.type === 'input_audio' && JSON.stringify(part).includes(full)).length, 1);
  assert.equal(inputs.filter(part => part.type === 'input_image' && JSON.stringify(part).includes(still)).length, 1);
  assert.deepEqual(await voice.client.stop(), []);
  voice.client = undefined;
  const files = await readdir(voice.home, { recursive: true });
  assert.ok(!files.some(path => /\.(jsonl|jpg|jpeg|wav)$/i.test(path)));
  for (const log of files.filter(path => /\.log$/i.test(path))) {
    const contents = await readFile(join(voice.home, log));
    assert.ok(!contents.includes(full.slice(0, 128)) && !contents.includes(still.slice(0, 128)));
  }
});

test('release ignores subsecond clips and sends a full second of native audio alone for an ending decision', async t => {
  const reply = { ...intent, ending: 'discard' };
  const { voice, requests } = await sdkFixture(t, reply);
  const release = audio => voice.interpret({ audio, includeNames: true, image: '/9j/2Q==' }, ['Private name'], false, true);
  for (const length of [0, sampleRate / 10, sampleRate * 999 / 1000, sampleRate - 1]) {
    assert.equal(await release(await encoded(tone.subarray(0, length))), undefined);
  }
  for (const samples of [new Int16Array(sampleRate), new Int16Array(30 * sampleRate)]) {
    await assert.rejects(release(await encoded(samples)), /Silent/);
  }
  assert.equal(requests.length, 0);
  assert.deepEqual(await release(await encoded(tone)), reply);
  assert.equal(requests.length, 1);
  const [request] = requests;
  const input = request.input.flatMap(item => item.content);
  assert.equal(input.filter(part => part.type === 'input_audio').length, 1);
  assert.ok(!input.some(part => part.type === 'input_image'));
  assert.doesNotMatch(JSON.stringify(request), /Private name/);
  assert.match(JSON.stringify(request), /ending/);
});

test('synthetic audio routes reviewed text into an existing local SDK chat only after confirmation', { timeout: 20_000 }, async t => {
  const sdk = await sdkFixture(t, { ...intent, target: 'TPM' });
  await sdk.voice.publish();
  const { host: listener } = sdk.voice.publication;
  const url = new URL(listener.url);
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(listener.token);
  url.searchParams.set('tkn', listener.token);
  const outbox = process.platform === 'win32' ? new Outbox(':memory:') : undefined;
  t.after(() => outbox?.close());
  const host = createHosts(endpointSource({ VOICE_AHP_URL_Fixture: url.href }, {
    discover: () => assert.fail('A standalone SDK host must not need editor discovery'),
  }), outbox);
  t.after(() => host.close());
  const app = new Companion({ host, voice: sdk.voice });
  const run = (action, fields) => app.act(action, { revision: app.revision, ...fields });
  const { sessions } = await run('connect');
  assert.equal(sessions.length, 1);
  await run('tpm', { id: sessions[0].id });
  const messages = [];
  sdk.target.on('user.message', event => messages.push(event.data));
  const idle = new Promise(resolve => sdk.target.on('session.idle', resolve));
  const { preview } = await run('voice', { audio, image });
  assert.equal(preview.recipient, sessions[0].id);
  assert.equal(preview.text, intent.text);
  assert.equal(messages.length, 0);
  assert.equal(sdk.requests.length, 1);
  if (outbox) assert.deepEqual(outbox.list(), []);
  const { notice } = await run('confirm', { id: preview.id });
  assert.match(notice, /accepted/);
  if (outbox) assert.deepEqual(outbox.list().map(item => item.state), ['started']);
  await idle;
  assert.deepEqual(messages.map(m => m.content), [intent.text]);
  assert.deepEqual(messages[0].attachments ?? [], []);
  assert.equal(JSON.stringify(sdk.requests.slice(1)).includes(audio), false);
  assert.equal(JSON.stringify(sdk.requests.slice(1)).includes(image), false);
});
