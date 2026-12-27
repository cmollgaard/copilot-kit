import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CopilotClient, RuntimeConnection } from '@microsoft/copilot-sdk';
import { createHosts } from '../ahp.mjs';
import { Companion } from '../companion.mjs';
import { endpointSource } from '../endpoints.mjs';
import { Outbox } from '../outbox/store.mjs';
import { Voice } from '../voice.mjs';
import { sampleRate, wave } from '../web/wave.mjs';

const tone = Int16Array.from({ length: sampleRate }, (_, i) => 9000 * Math.sin(2 * Math.PI * 440 * i / sampleRate));
const encoded = async samples => Buffer.from(await wave(samples).arrayBuffer()).toString('base64');
const audio = await encoded(tone.subarray(0, sampleRate / 2));
const intent = { kind: 'tell', target: 'Design', text: 'Check the release' };

test('only an opted-in still and names accompany a clip in a fresh, tool-free Astra session', async () => {
  const voice = new Voice();
  const messages = [], deleted = [];
  voice.client = {
    async createSession(options) {
      assert.equal(options.model, 'gpt-6.3-astra');
      assert.deepEqual(options.tools.availableTools, []);
      assert.equal(options.enableConfigDiscovery, false);
      return {
        sessionId: messages.length,
        async sendAndWait(request) {
          messages.push(request);
          return { data: { content: JSON.stringify(intent) } };
        },
        async disconnect() {},
      };
    },
    async deleteSession(id) { deleted.push(id); },
  };
  const names = ['Fixture name'];
  const image = '/9j/2Q==';
  assert.deepEqual(await voice.interpret({ audio, image, includeNames: true }, names, false), intent);
  await voice.interpret({ audio }, names, true);
  assert.match(messages[0].prompt, /Fixture name/);
  assert.equal(messages[0].attachments[1].mimeType, 'image/jpeg');
  assert.doesNotMatch(messages[1].prompt, /Fixture name/);
  assert.deepEqual(messages[1].attachments, [{ type: 'blob', data: audio, mimeType: 'audio/wav', displayName: 'command.wav' }]);
  assert.deepEqual(deleted, [0, 1]);
  await assert.rejects(voice.interpret({ audio: 'not a wav' }, names), /WAV/);
  assert.equal(messages.length, 2);
});

test('a late interpreter session is cleaned up without uploading after the deadline', async t => {
  const voice = new Voice();
  const creating = Promise.withResolvers(), opened = Promise.withResolvers(), deleted = Promise.withResolvers();
  let uploads = 0;
  voice.client = {
    createSession() { creating.resolve(); return opened.promise; },
    async deleteSession(id) { deleted.resolve(id); },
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
    sessionId: 'late', async sendAndWait() { uploads++; }, async abort() {}, async disconnect() {},
  });
  assert.equal(await deleted.promise, 'late');
  assert.equal(uploads, 0);
  assert.deepEqual(app.view().preview, preview);
});

test('a timed-out SDK wait stops only the private interpreter, with no automatic retry', async () => {
  const voice = new Voice();
  const calls = [];
  voice.client = {
    async createSession() {
      return {
        sessionId: 'interpreter',
        async sendAndWait() { calls.push('send'); throw new Error('Timeout after 60000ms waiting for session.idle'); },
        async abort() { calls.push('abort'); },
        async disconnect() { calls.push('disconnect'); },
      };
    },
    async deleteSession(id) { calls.push(`delete ${id}`); },
  };
  await assert.rejects(voice.interpret({ audio }, [], false), /timed out/);
  assert.deepEqual(calls, ['send', 'abort', 'disconnect', 'delete interpreter']);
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
  const client = new CopilotClient({
    mode: 'empty', github: { token: '', useLoggedInUser: false }, observability: { logLevel: 'none' },
    runtime: RuntimeConnection.forInProcess({ baseDirectory: join(voice.home, 'profile') }),
  });
  let target;
  voice.client = {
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
    deleteSession: id => client.deleteSession(id),
    // Accountless fixture only. Keep the random connection gate and ephemeral loopback listener.
    startAhpHost: options => client.startAhpHost({
      ...options, authentication: { mode: 'none' }, localServer: { ...options.localServer, port: 0 },
    }),
    stop: () => client.stop(),
  };
  await client.start();
  return { voice, requests, get target() { return target; } };
}

test('bundled SDK sends native audio to a local Responses fixture, with no Copilot account or model', async t => {
  const { voice, requests } = await sdkFixture(t, intent);
  const result = await voice.interpret({ audio }, [], false);
  assert.deepEqual(result, intent);
  const [received] = requests;
  const input = received.input.flatMap(item => item.content).find(part => part.type === 'input_audio');
  assert.ok(input, 'No native input_audio part in the Responses request');
  assert.ok(JSON.stringify(input).includes(audio), 'The WAV changed during delivery');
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
  const { preview } = await run('voice', { audio });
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
});
