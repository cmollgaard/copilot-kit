import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as secureServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import tls from 'node:tls';
import { chatReducer } from '@microsoft/agent-host-protocol';
import { WebSocketServer } from 'ws';
import { createHosts } from '../ahp.mjs';
import { Companion } from '../companion.mjs';
import { discoverLocal, endpointSource } from '../endpoints.mjs';
import { readEndpoint } from '../hosts.mjs';
import { Outbox } from '../outbox/store.mjs';
import { deliverPending, startWorker } from '../outbox/worker.mjs';
import { localFile } from '../outbox/windows.mjs';
import { serve } from '../server.mjs';

const session = 'ahp-session:/s1';
const createdAt = '2026-01-01T00:00:00Z';
const other = { resource: 'ahp-chat:/a', title: 'Other chat', status: 1 };
const chosen = { resource: 'ahp-chat:/b', title: 'Release', status: 33 };
const standalone = env => endpointSource(env, {
  discover: () => assert.fail('Configured hosts must not invoke editor discovery'),
});
const configured = env => createHosts(standalone(env));
const windows = { skip: process.platform !== 'win32' };
const pipeName = () => String.raw`\\.\pipe\vscode-agent-host-fixture-${crypto.randomUUID()}`;

async function fixture(t, { pipe, voice, port = 0, outbox, pfx } = {}) {
  const server = pfx ? secureServer({ pfx }) : createServer();
  const listener = new WebSocketServer({ server });
  server.listen(pipe ?? { host: '127.0.0.1', port });
  await once(listener, 'listening');
  t.after(() => { listener.close(); if (server.listening) server.close(); });
  const state = {
    title: 'Lead', provider: 'example', lifecycle: 'ready', status: 1,
    chats: [other, { ...chosen }], defaultChat: chosen.resource,
  };
  const events = [];
  const endpoint = pipe ? undefined : `${pfx ? 'wss' : 'ws'}://127.0.0.1:${listener.address().port}`;
  const connectionToken = crypto.randomUUID();
  const editor = {
    schemaVersion: 2, type: 'editor', pid: process.pid, instanceId: 'fixture', connectionToken,
    endpoint: { type: 'socket', path: pipe },
  };
  const source = pipe ? endpointSource({}, { discover: () => [editor] })
    : standalone({ VOICE_AHP_URL: endpoint, VOICE_AHP_DIRECT_TLS: pfx ? '1' : '0' });
  const host = createHosts(source, outbox);
  t.after(() => host.close());
  const app = new Companion({ host, defaultName: 'Lead', voice, desktop: Boolean(voice) });
  const run = (action, input) => app.act(action, { revision: app.revision, ...input });
  const fixture = { app, state, events, run, endpoint, editor, server, listener, source, createdAt, echo: 'accept', extra: [] };
  listener.on('connection', (socket, request) => {
    fixture.socket = socket;
    fixture.authorized = new URL(request.url, 'ws://localhost').searchParams.get('tkn') === connectionToken;
    if (pipe) assert.ok(new URL(request.url, 'ws://localhost').searchParams.get('tkn') === connectionToken);
    const emit = message => socket.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
    let clientId;
    socket.on('message', data => {
      const { id, method, params } = JSON.parse(data);
      events.push({ method, params });
      const { channel } = params;
      if (method === fixture.disconnectOn) return socket.close();
      if (method === 'initialize') {
        clientId = params.clientId;
        assert.equal(channel, 'ahp-root://');
        assert.ok(params.protocolVersions.includes('0.9.0'));
        emit({ id, result: { protocolVersion: '0.9.0', snapshots: [], serverSeq: 0 } });
      } else if (method === 'listSessions') {
        assert.equal(channel, 'ahp-root://');
        emit({ id, result: params.cursor
          ? { items: fixture.absent ? [] : [{ ...state, resource: session, createdAt: fixture.createdAt }, ...fixture.extra],
            nextCursor: fixture.nextCursor }
          : { items: [
            { resource: 'ahp-session:/archived', title: 'Lead', status: 65 },
            { resource: 'provider:/legacy', title: 'Lead', status: 1 },
          ], nextCursor: 'page2' } });
      } else if (method === 'subscribe') {
        const value = channel === session ? state : state.chats.find(c => c.resource === channel);
        emit({ id, result: { snapshot: { resource: channel, state: value, fromSeq: 0 } } });
      } else if (method === 'unsubscribe') {
        assert.ok([session, chosen.resource, other.resource].includes(channel));
      } else if (method === 'dispatchAction') {
        if (params.action.type === 'chat/pendingMessageSet' && fixture.echo !== 'reject') {
          assert.equal(channel, chosen.resource);
          state.chats[1] = chatReducer(state.chats[1], params.action);
        }
        if (fixture.echo === 'lost') return socket.close();
        if (fixture.echo === 'silent') return fixture.dispatched();
        const origin = { clientId, clientSeq: params.clientSeq };
        emit({ method: 'action', params: { channel, action: params.action, serverSeq: 1,
          origin: { ...origin, clientId: 'different' } } });
        emit({ method: 'action', params: { channel, action: params.action, serverSeq: 2, origin,
          rejectionReason: fixture.echo === 'reject' ? 'Private host detail' : undefined } });
      } else {
        assert.fail(`Unexpected AHP method: ${method}`);
      }
    });
  });
  return fixture;
}

async function disconnect(f) {
  const closed = once(f.socket, 'close');
  f.socket.close();
  await closed;
}

test('only trusted loopback endpoints with distinct labels can replace local discovery', () => {
  for (const url of ['ws://example.org', 'file:///example', 'http://127.0.0.1', 'ws://user@127.0.0.1',
    'ws://127.0.0.1/#part', 'bad', '']) {
    assert.throws(() => configured({ VOICE_AHP_URL: url }), /loopback/);
  }
  const url = 'wss://[::1]:443/host';
  assert.doesNotThrow(() => configured({ VOICE_AHP_URL_WORK_2: url }));
  assert.throws(() => configured({ VOICE_AHP_URL: url, VOICE_AHP_URL_PRIMARY: url }), /distinct label/);
  assert.throws(() => configured({ VOICE_AHP_URL_2: url }), /label/);
  for (const config of [{}, { VOICE_AHP_URL: 'ws://127.0.0.1' }, { VOICE_AHP_URL: url },
    { VOICE_AHP_URL: 'wss://[::1]', VOICE_AHP_URL_WORK: 'wss://127.0.0.1' }]) {
    assert.throws(() => standalone({ ...config, VOICE_AHP_DIRECT_TLS: '1' }), /dedicated/);
  }
});

test('Stable and Insiders share exact entries, but partial or conflicting discovery cannot route', async () => {
  const first = { schemaVersion: 2, type: 'editor', pid: 1, instanceId: 'a', connectionToken: 'fixture',
    endpoint: { type: 'socket', path: pipeName() } };
  const second = { ...first, pid: 2, instanceId: 'b', endpoint: { type: 'socket', path: pipeName() } };
  const missing = Object.assign(new Error('Missing CLI'), { code: 'ENOENT' });
  const run = (stable, insiders) => async (exe, args) => {
    assert.deepEqual(args, ['agent', 'endpoints', '--log', 'off']);
    const entries = ({ 'code-tunnel.exe': stable, 'code-tunnel-insiders.exe': insiders })[exe];
    if (entries instanceof Error) throw entries;
    return { stdout: JSON.stringify({ endpoints: entries }) };
  };
  const collect = (a, b) => endpointSource({}, { discover: () => discoverLocal(run(a, b)) }).discover();
  const hosts = await collect([first], [first, second]);
  assert.equal(hosts.length, 2);
  assert.match(hosts[0].label, /Stable/);
  assert.match(hosts[1].label, /Insiders/);
  assert.equal((await collect(missing, [second])).length, 1);
  assert.equal((await collect([first], missing)).length, 1);
  await assert.rejects(collect(missing, missing), /PATH/);
  await assert.rejects(collect([first], new Error('private')), /Insiders/);
  await assert.rejects(collect([first], [{ ...first, connectionToken: 'changed' }]), /Conflicting/);
  await assert.rejects(collect([first], [{ ...second, endpoint: first.endpoint }]), /Conflicting/);
  await assert.rejects(collect([first], [{ ...second, endpoint: { type: 'socket', path: 'not local' } }]), /Incomplete/);
});

test('standalone local discovery uses the advertised loopback listener and no durable peer', async t => {
  const f = await fixture(t);
  const entry = { ...f.editor, type: 'standalone',
    endpoint: { type: 'tcp', host: '127.0.0.1', port: f.listener.address().port } };
  const source = endpointSource({}, { discover: () => [entry] });
  const host = createHosts(source, {});
  t.after(() => host.close());
  const [item] = await host.list();
  assert.equal(f.authorized, true);
  assert.match(item.detail, /standalone/);
  assert.equal((await host.review(item)).offline, 'review');
  for (const host of ['localhost', '0.0.0.0', 'example.org', '127.0.0.1@example.org']) {
    entry.endpoint.host = host;
    await assert.rejects(source.discover(), /Incomplete/);
  }
});

test('configured pin checks the exact resource across all hosts, title and default chat', async t => {
  const a = await fixture(t), b = await fixture(t);
  b.state.title = 'Different title';
  const source = endpointSource({ VOICE_AHP_URL_One: a.endpoint, VOICE_AHP_URL_Two: b.endpoint,
    VOICE_TPM_SESSION: session });
  const host = createHosts(source);
  t.after(() => host.close());
  const app = new Companion({ desktop: true, host, defaultName: 'Lead' });
  const load = () => app.act('connect', { revision: app.revision });
  await assert.rejects(load(), /exactly one host/);
  b.absent = true;
  a.state.title = 'lead';
  await assert.rejects(load(), /not be matched/);
  a.state.title = 'Lead';
  a.state.defaultChat = undefined;
  await assert.rejects(load(), /unambiguous/);
  a.state.defaultChat = chosen.resource;
  const loaded = await load();
  assert.equal(loaded.tpm, loaded.sessions[0].id);
  b.absent = false;
  await assert.rejects(host.review(app.sessions[0], { automatic: true }), /changed/);
  assert.equal((await load()).tpm, null);
  assert.ok(![...a.events, ...b.events].some(e => e.method === 'dispatchAction'));
});

test('host entry disables terminal echo before prompting and refuses a TTY without raw mode', async () => {
  const input = new PassThrough(), notice = new PassThrough();
  input.isTTY = true;
  await assert.rejects(readEndpoint(input, notice), /Cannot hide/);
  assert.equal(notice.read(), null);
  input.setRawMode = value => { input.isRaw = value; };
  const result = readEndpoint(input, notice);
  assert.equal(input.isRaw, true);
  const url = 'ws://127.0.0.1/?tkn=fixture';
  input.end(`${url}\r\n`);
  assert.equal(await result, url);
  assert.equal(input.isRaw, false);
  assert.ok(!notice.read().includes(url));
});

test('DPAPI hosts work for desktop and worker, never appear in views, and cannot override explicit URLs', windows, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'companion-hosts-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const env = { LOCALAPPDATA: directory, VOICE_TPM_SESSION: session };
  const f = await fixture(t);
  const token = f.editor.connectionToken;
  const config = (command, input = '', ...flags) => {
    const result = spawnSync(process.execPath, ['hosts.mjs', command, 'Fixture', ...flags], {
      cwd: join(import.meta.dirname, '..'), env: { ...process.env, ...env }, input, encoding: 'utf8',
      windowsHide: true, timeout: 15_000,
    });
    assert.ok(![token, f.endpoint].some(secret => (result.stdout + result.stderr).includes(secret)));
    return result.status;
  };
  assert.equal(config('set', `ws://example.org/?tkn=${token}\n`), 1);
  assert.equal(config('set', `${f.endpoint}/?tkn=${token}\n`), 0);
  assert.equal(config('set', '\n'), 1);
  assert.equal(config('set', `${f.endpoint}/?tkn=${token}\n`, '--direct-tls'), 1);
  assert.throws(() => endpointSource({ ...env, VOICE_AHP_DIRECT_TLS: '1' }), /dedicated/);
  const file = localFile('hosts.dpapi', env);
  const stored = readFileSync(file);
  assert.ok(!stored.includes(token) && !stored.includes(f.endpoint));
  for (const desktop of [false, true]) {
    const source = endpointSource(env, { discover: () => assert.fail('Unexpected discovery') });
    const host = createHosts(source);
    t.after(() => host.close());
    const app = new Companion({ desktop, host, defaultName: 'Lead' });
    const loaded = await app.act('connect', { revision: 0 });
    assert.equal(f.authorized, true);
    assert.match(loaded.sessions[0].detail, /^Fixture /);
    assert.ok(!JSON.stringify(loaded).includes(token));
    assert.equal(loaded.tpm, loaded.sessions[0].id);
    await host.close();
  }
  writeFileSync(file, Buffer.from('damaged'));
  assert.throws(() => endpointSource(env), /protected hosts/);
  assert.deepEqual(endpointSource({ ...env, VOICE_AHP_URL: f.endpoint }).discover().map(s => s.label), ['Primary']);
  writeFileSync(file, stored);
  assert.equal(config('remove'), 0);
  assert.match(endpointSource(env).label, /VS Code/);
});

test('the HTTP preview and confirmation reach only the reviewed Windows pipe chat', windows, async t => {
  const { app, events } = await fixture(t, { pipe: pipeName() });
  const { origin, close, authorization } = await serve(app);
  t.after(close);
  const post = async (action, fields) => {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ revision: app.revision, action, ...fields }),
    });
    assert.equal(response.status, 200);
    return (await response.json()).state;
  };
  const loaded = await post('connect');
  assert.equal(loaded.sessions.length, 1);
  assert.match(loaded.sessions[0].detail, /^VS Code /);
  const { preview } = await post('type', { text: 'Tell TPM: fixture only' });
  assert.equal(preview.recipient, loaded.current);
  assert.ok(!events.some(e => e.method === 'dispatchAction'));
  const confirmed = await post('confirm', { id: preview.id });
  assert.match(confirmed.notice, /Host accepted/);
  const sent = events.filter(e => e.method === 'dispatchAction');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].params.channel, chosen.resource);
  assert.equal(sent[0].params.action.message.text, 'fixture only');
});

test('a desktop pin requires the exact local session, title and writable chat, and never follows a new pipe', windows, async t => {
  const a = await fixture(t, { pipe: pipeName() });
  const b = await fixture(t, { pipe: pipeName() });
  let editors = [a.editor];
  const host = createHosts(endpointSource({ VOICE_TPM_SESSION: session }, {
    discover: () => editors,
  }));
  t.after(() => host.close());
  const app = new Companion({ desktop: true, host, defaultName: 'Lead' });
  const load = () => app.act('connect', { revision: app.revision });
  editors = [a.editor, { ...b.editor, connectionToken: undefined }];
  await assert.rejects(load(), /Incomplete/);
  editors = [{ ...a.editor, pid: process.pid + 1 }];
  await assert.rejects(load(), /changed|AHP request failed/);
  assert.equal(a.authorized, undefined);
  assert.equal(a.events.length, 0);
  editors = [a.editor, { ...b.editor, instanceId: 'second' }];
  await assert.rejects(load(), /not be matched/);
  editors = [a.editor];
  a.state.title = 'Someone else';
  await assert.rejects(load(), /not be matched/);
  a.state.title = 'Lead';
  a.state.defaultChat = undefined;
  await assert.rejects(load(), /unambiguous/);
  a.state.defaultChat = chosen.resource;
  const loaded = await load();
  assert.equal(loaded.tpm, loaded.sessions[0].id);
  assert.equal(loaded.current, loaded.tpm);
  assert.ok(a.events.some(e => e.method === 'subscribe' && e.params.channel === chosen.resource));
  editors = [b.editor];
  const refreshed = await load();
  assert.equal(refreshed.current, null);
  assert.equal(refreshed.tpm, null);
  assert.notEqual(refreshed.sessions[0].id, loaded.current);
  assert.equal(b.events.filter(e => e.method === 'initialize').length, 2);
  assert.ok(![...a.events, ...b.events].some(e => e.method === 'dispatchAction'));
});

test('identical names and URIs on different hosts stay bound to the selected connection', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  const host = configured({ VOICE_AHP_URL_First: a.endpoint, VOICE_AHP_URL_Second: b.endpoint });
  t.after(() => host.close());
  const app = new Companion({ host, defaultName: 'Lead' });
  const { current } = await app.act('connect', { revision: 0 });
  assert.equal(current, null);
  const prompt = await app.act('type', { revision: 1, text: 'Tell Lead: review only' });
  assert.equal(new Set(prompt.choices).size, 2);
  assert.match(prompt.sessions[1].detail, /Second/);
  const { preview } = await app.act('type', { revision: 2, text: '2' });
  await app.act('confirm', { revision: 3, id: preview.id });
  assert.ok(!a.events.some(e => e.method === 'dispatchAction'));
  assert.equal(b.events.filter(e => e.method === 'dispatchAction').length, 1);
  assert.equal(b.events.filter(e => e.method === 'initialize').length, 1);
});

test('a replacement on the same loopback port cannot inherit a recipient, armed release or approval', async t => {
  const voice = { interpret: () => assert.fail('Refresh must require a fresh recipient check') };
  const a = await fixture(t, { voice });
  const { app, run } = a;
  const loaded = await run('connect');
  assert.equal(loaded.loadLabel, 'Load AHP sessions');
  assert.match(loaded.sessions[0].detail, /^Primary /);
  await run('prepare');
  const { preview } = await run('type', { text: 'Old draft' });
  const { review } = app.draft;
  assert.deepEqual(Object.keys(app.sessions[0]).sort(), ['detail', 'id', 'title']);
  assert.deepEqual(Object.keys(review).sort(), ['label', 'queued', 'waiting']);
  await assert.rejects(run('connect'), /current preview/);
  const { port } = a.server.address();
  await disconnect(a);
  await new Promise(resolve => a.server.close(resolve));
  const b = await fixture(t, { port });
  assert.equal(b.endpoint, a.endpoint);
  assert.equal(app.view().disconnected, true);
  await assert.rejects(run('confirm', { id: preview.id }), /disconnected/);
  assert.equal(app.view().preview.text, 'Old draft');
  assert.equal(app.view().preview.id, undefined);
  assert.equal(b.events.length, 0);
  await run('cancel');
  const fresh = await run('connect');
  assert.equal(fresh.current, null);
  assert.equal(fresh.tpm, null);
  assert.equal(fresh.sessions[0].detail, loaded.sessions[0].detail);
  assert.notEqual(fresh.sessions[0].id, loaded.current);
  await assert.rejects(run('switch', { id: loaded.current }), /unavailable/);
  await assert.rejects(run('confirm', { id: preview.id }), /expired/);
  await assert.rejects(app.host.send(app.sessions[0], review, 'Old draft'), /changed/);
  await run('tpm', { id: fresh.sessions[0].id });
  await assert.rejects(run('release'), /unavailable/);
  const next = await run('type', { text: 'Fresh draft' });
  await run('confirm', { id: next.preview.id });
  const sent = [...a.events, ...b.events].filter(e => e.method === 'dispatchAction');
  assert.deepEqual(sent.map(e => e.params.action.message.text), ['Fresh draft']);
});

test('approved typing and offline release survive restart and drain in order to the verified pipe only', windows, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'voice-restart-test-'));
  const file = join(directory, 'test.sqlite');
  let outbox = new Outbox(file);
  t.after(() => {
    outbox.close();
    rmSync(directory, { recursive: true });
  });
  const voice = { interpret: async () => ({ kind: 'message', target: '', text: 'Second', ending: 'clear' }) };
  const f = await fixture(t, { pipe: pipeName(), outbox, voice });
  const { current } = await f.run('connect');
  await f.run('prepare');
  const { preview } = await f.run('type', { text: 'First' });
  assert.deepEqual(outbox.list(), []);
  await disconnect(f);
  assert.match((await f.run('confirm', { id: preview.id })).notice, /Waiting locally/);
  const released = await f.run('release', { audio: 'not persisted', image: 'not persisted' });
  assert.equal(released.canWait, true);
  assert.equal(released.preview.onRelease, true);
  assert.equal(outbox.list().length, 1);
  await f.run('confirm', { id: released.preview.id });
  await assert.rejects(f.run('confirm', { id: released.preview.id }), /expired/);
  const [second, first] = outbox.list();
  assert.ok(second.blocked && !first.blocked);
  assert.doesNotMatch(JSON.stringify(outbox.read(second.id)), /not persisted|ahp-session:|ahp-chat:|clientId|tkn|pipe/);
  assert.notEqual(second.id, released.preview.id);
  assert.ok(!f.events.some(e => e.method === 'dispatchAction'));
  await f.app.host.close();
  outbox.close();
  outbox = new Outbox(file);
  await deliverPending(outbox, endpointSource({}, { discover: () => [] }));
  f.absent = true;
  await deliverPending(outbox, f.source);
  f.absent = false;
  assert.equal(outbox.status(first.id), 'waiting');
  await deliverPending(outbox, f.source);
  assert.equal(outbox.status(first.id), 'started');
  assert.equal(outbox.status(second.id), 'waiting');
  f.state.chats[1].status = 24;
  await deliverPending(outbox, f.source);
  await deliverPending(outbox, f.source);
  assert.equal(outbox.status(second.id), 'queued');
  assert.equal(f.app.current, current);
  const sent = f.events.filter(e => e.method === 'dispatchAction').map(e => e.params);
  assert.deepEqual(sent.map(p => [p.channel, p.action.turnId ?? p.action.id, p.action.message.text, p.action.kind]), [
    [chosen.resource, first.id, 'First', undefined], [chosen.resource, second.id, 'Second', 'queued'],
  ]);
});

test('offline work stops for a different pipe, session incarnation, chat or lost acknowledgment', windows, async t => {
  const outbox = new Outbox(':memory:');
  t.after(() => outbox.close());
  const a = await fixture(t, { pipe: pipeName(), outbox });
  const b = await fixture(t, { pipe: pipeName() });
  await a.run('connect');
  await disconnect(a);
  const approve = async () => {
    const { preview } = await a.run('type', { text: 'Keep this' });
    assert.equal(preview.offline, 'waiting');
    await a.run('confirm', { id: preview.id });
    return outbox.list()[0].id;
  };
  for (const change of ['host', 'session', 'chat', 'provider', 'duplicate']) {
    const id = await approve();
    if (change === 'session') a.createdAt = '2026-01-01T00:00:01Z';
    if (change === 'chat') a.state.defaultChat = other.resource;
    if (change === 'provider') a.state.chats[1].provider = 'different';
    if (change === 'duplicate') a.state.chats.push(chosen);
    await deliverPending(outbox, change === 'host' ? b.source : a.source);
    a.createdAt = createdAt;
    a.state.defaultChat = chosen.resource;
    a.state.chats = [other, { ...chosen }];
    await deliverPending(outbox, a.source);
    assert.equal(outbox.status(id), 'review');
    outbox.cancel(id, 'review');
  }
  assert.ok(![...a.events, ...b.events].some(e => e.method === 'dispatchAction'));
  const id = await approve();
  a.echo = 'lost';
  await deliverPending(outbox, a.source);
  await deliverPending(outbox, a.source);
  assert.equal(outbox.status(id), 'uncertain');
  assert.equal(outbox.read(id).text, 'Keep this');
  assert.equal(a.events.filter(e => e.method === 'dispatchAction').length, 1);
});

// Issue short-lived fixture certificates in memory. Never install a trust root or write a key file.
function certificate() {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
    $ErrorActionPreference='Stop'
    $rsa=[Security.Cryptography.RSA]::Create(2048)
    $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Fixture-' + [guid]::NewGuid(),$rsa,
      [Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $req.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509Extension]::new(
      '2.5.29.17',[byte[]](48,6,135,4,127,0,0,1),$false))
    $cert=$req.CreateSelfSigned([DateTimeOffset]::Now.AddMinutes(-1),[DateTimeOffset]::Now.AddHours(1))
    [Console]::WriteLine([Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx)))
    [Console]::WriteLine([Convert]::ToBase64String($cert.RawData))
  `], { windowsHide: true, timeout: 10_000, encoding: 'utf8' });
  assert.equal(result.status, 0, 'Cannot create an in-memory TLS fixture');
  const [pfx, raw] = result.stdout.trim().split(/\r?\n/);
  return { pfx: Buffer.from(pfx, 'base64'), ca: new X509Certificate(Buffer.from(raw, 'base64')).toString() };
}

test('a dedicated standalone TLS host can restart, but even a trusted replacement cannot inherit its work', windows, async t => {
  const original = certificate(), replacement = certificate();
  const outbox = new Outbox(':memory:');
  t.after(() => outbox.close());
  const f = await fixture(t, { outbox, pfx: original.pfx });
  await assert.rejects(f.run('connect'), /AHP request failed/);
  const connect = tls.connect;
  t.mock.method(tls, 'connect', (options, ...args) =>
    connect({ ...options, ca: [original.ca, replacement.ca] }, ...args));
  const forwarded = createHosts(standalone({ VOICE_AHP_URL: f.endpoint }), outbox);
  t.after(() => forwarded.close());
  const [session] = await forwarded.list();
  assert.equal((await forwarded.review(session)).offline, 'review');
  await forwarded.close();
  await f.run('connect');
  const { port } = f.server.address();
  await disconnect(f);
  await new Promise(resolve => f.server.close(resolve));
  const approve = async () => {
    const { preview } = await f.run('type', { text: 'Synthetic TLS delivery' });
    assert.equal(preview.offline, 'waiting');
    await f.run('confirm', { id: preview.id });
    return outbox.list()[0].id;
  };
  const first = await approve();
  const wrong = await fixture(t, { port, pfx: replacement.pfx });
  await deliverPending(outbox, wrong.source);
  assert.equal(outbox.status(first), 'review');
  assert.ok(!wrong.events.some(e => e.method === 'dispatchAction'));
  outbox.cancel(first, 'review');

  const second = await approve();
  const restarted = await fixture(t, { pfx: original.pfx });
  const directory = mkdtempSync(join(tmpdir(), 'companion-direct-'));
  t.after(() => rmSync(directory, { recursive: true }));
  const local = { LOCALAPPDATA: directory };
  const saved = spawnSync(process.execPath, ['hosts.mjs', 'set', 'Test', '--direct-tls'], {
    cwd: join(import.meta.dirname, '..'), env: { ...process.env, ...local },
    input: `${restarted.endpoint}/?tkn=${restarted.editor.connectionToken}\n`, windowsHide: true, timeout: 15_000,
  });
  assert.equal(saved.status, 0);
  const stored = endpointSource(local);
  const checking = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const worker = startWorker(outbox, { async discover() {
    checking.resolve();
    await proceed.promise;
    return restarted.source.discover();
  } });
  await checking.promise;
  const stopped = worker.stop();
  proceed.resolve();
  await stopped;
  assert.equal(outbox.status(second), 'waiting');
  assert.ok(!restarted.events.some(e => e.method === 'dispatchAction'));
  const offline = Promise.withResolvers();
  let online = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scheduled = startWorker(outbox, { discover: () => online ? stored.discover() : [] }, offline.resolve);
  await offline.promise;
  assert.equal(outbox.status(second), 'waiting');
  const connected = once(restarted.listener, 'connection');
  online = true;
  t.mock.timers.tick(15_001);
  const [socket] = await connected;
  await once(socket, 'close');
  await scheduled.stop();
  assert.equal(restarted.authorized, true);
  assert.equal(outbox.status(second), 'started');
  assert.deepEqual(restarted.events.filter(e => e.method === 'dispatchAction').map(e => e.params.action.turnId), [second]);
});

test('a stale named release needs review and cannot be overtaken by a new approval on a fresh connection', windows, async t => {
  const outbox = new Outbox(':memory:');
  t.after(() => outbox.close());
  const voice = { interpret: () => ({ kind: 'tell', target: 'Lead', text: 'First', ending: 'clear' }) };
  const f = await fixture(t, { pipe: pipeName(), outbox, voice });
  await f.run('connect');
  await f.run('prepare');
  await disconnect(f);
  const { preview } = await f.run('release');
  await f.run('confirm', { id: preview.id });
  const [first] = outbox.list();
  f.extra = [{ ...f.state, resource: 'ahp-session:/duplicate', createdAt }];
  await deliverPending(outbox, f.source);
  assert.equal(outbox.status(first.id), 'review');
  f.extra = [];
  const fresh = await f.run('connect');
  assert.equal(fresh.current, null);
  await f.run('switch', { id: fresh.sessions[0].id });
  const draft = await f.run('type', { text: 'Second' });
  const confirmed = await f.run('confirm', { id: draft.preview.id });
  assert.match(confirmed.notice, /Waiting locally/);
  assert.equal(outbox.list()[0].blocked, 1);
  assert.ok(!f.events.some(e => e.method === 'dispatchAction'));
  outbox.cancel(first.id, 'review');
  const untouched = await f.run('type', { text: 'Not approved' });
  await deliverPending(outbox, f.source);
  assert.deepEqual(f.app.view(), untouched);
  assert.deepEqual(f.events.filter(e => e.method === 'dispatchAction').map(e => e.params.action.message.text), ['Second']);
});

test('plain loopback works online but a disconnected approval requires review and can be cancelled over HTTP', windows, async t => {
  const outbox = new Outbox(':memory:');
  const f = await fixture(t, { outbox });
  const service = await serve(f.app, { outbox });
  t.after(service.close);
  const post = async (action, fields) => {
    const response = await fetch(`${service.origin}/api`, {
      method: 'POST', headers: { origin: service.origin, authorization: service.authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ action, revision: f.app.revision, ...fields }),
    });
    return response.json();
  };
  await post('connect');
  const live = await post('type', { text: 'Approved online' });
  const receipt = await post('confirm', { id: live.state.preview.id });
  assert.equal(receipt.outbox.items[0].state, 'started');
  const dropping = await post('type', { text: 'Lost before dispatch' });
  f.disconnectOn = 'listSessions';
  const interrupted = await post('confirm', { id: dropping.state.preview.id });
  assert.equal(interrupted.error, undefined);
  assert.match(interrupted.state.notice, /Saved locally.*Outbox/);
  assert.equal(interrupted.state.preview, undefined);
  const [stopped] = interrupted.outbox.items;
  assert.equal(stopped.state, 'review');
  assert.equal(outbox.read(stopped.id).text, 'Lost before dispatch');
  await post('cancelDelivery', stopped);
  const local = await post('type', { text: 'Needs review' });
  assert.equal(local.state.preview.offline, 'review');
  assert.equal(outbox.list().length, 1);
  const saved = await post('confirm', { id: local.state.preview.id });
  const [item] = saved.outbox.items;
  assert.equal(item.state, 'review');
  await deliverPending(outbox, f.source);
  assert.doesNotMatch(JSON.stringify(await post('health')), /Needs review|Approved online/);
  assert.equal((await post('outboxText', { id: item.id })).text, 'Needs review');
  assert.match((await post('cancelDelivery', { id: item.id, state: 'waiting' })).error, /changed/);
  assert.equal((await post('cancelDelivery', item)).outbox.items.length, 1);
  assert.equal(f.events.filter(e => e.method === 'dispatchAction').length, 1);
});

test('manual selection adopts updated titles without pinning voice before opt-in', windows, async t => {
  const outbox = new Outbox(':memory:');
  t.after(() => outbox.close());
  const voice = { interpret: () => ({ kind: 'message', target: '', text: 'Test', ending: 'clear' }) };
  const f = await fixture(t, { outbox, voice });
  const { current } = await f.run('connect');
  for (const action of ['tpm', 'switch', 'type']) {
    f.state.title = 'Updated ' + action;
    const selected = await f.run(action, { id: current, text: 'Back to TPM' });
    assert.equal(selected.current, current);
    assert.equal(selected.sessions[0].title, f.state.title);
    assert.ok(selected.notice.includes(f.state.title));
  }
  f.state.chats[1].title = 'Host-generated title';
  await f.run('prepare');
  f.state.chats[1].title = 'Changed after opt-in';
  await assert.rejects(f.run('release'), /changed/);
  assert.deepEqual(outbox.list(), []);
  assert.ok(!f.events.some(e => e.method === 'dispatchAction'));
});

test('an incomplete second host invalidates the whole catalog, including during voice review', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  b.state.title = 'Other';
  const host = configured({ VOICE_AHP_URL: a.endpoint, VOICE_AHP_URL_OTHER: b.endpoint });
  t.after(() => host.close());
  const voice = { interpret: async () => ({ kind: 'message', target: '', text: 'Wait', ending: 'clear' }) };
  const app = new Companion({ desktop: true, host, voice, defaultName: 'Lead' });
  const run = action => app.act(action, { revision: app.revision });
  await run('connect');
  await run('prepare');
  b.nextCursor = 'page2';
  await assert.rejects(run('release'), /completely/);
  assert.equal(app.view().disconnected, true);
  assert.equal(app.view().preview.id, undefined);
  await run('cancel');
  await assert.rejects(run('connect'), /completely/);
  assert.deepEqual(app.view().sessions, []);
  assert.equal(app.view().current, null);
  assert.equal(app.view().disconnected, true);
  b.nextCursor = undefined;
  const refreshed = await run('connect');
  assert.equal(refreshed.sessions.length, 2);
  assert.equal(refreshed.current, null);
  assert.ok(![...a.events, ...b.events].some(e => e.method === 'dispatchAction'));
});

test('real AHP client follows pagination and dispatches text once to the reviewed default chat', async t => {
  const { run, events } = await fixture(t);
  const { sessions, current } = await run('connect');
  assert.equal(sessions.length, 1);
  assert.equal(current, sessions[0].id);
  assert.equal(sessions[0].resource, undefined);
  const { preview } = await run('type', { text: 'Release the notes' });
  assert.match(preview.chat, /Release/);
  assert.ok(!events.some(e => e.method === 'dispatchAction'));
  const { notice } = await run('confirm', { id: preview.id });
  assert.match(notice, /accepted/);
  const sent = events.filter(e => e.method === 'dispatchAction');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].params.channel, chosen.resource);
  assert.equal(sent[0].params.action.type, 'chat/turnStarted');
  assert.deepEqual(sent[0].params.action.message, { text: 'Release the notes', origin: { kind: 'user' } });
});

test('review shows a resolved catalog name but a later rename invalidates approval', async t => {
  const { run, events, state } = await fixture(t);
  await run('connect');
  state.title = 'Resolved title';
  const { preview, notice, sessions } = await run('type', { text: 'Check this' });
  assert.equal(sessions.find(s => s.id === preview.recipient).title, state.title);
  assert.match(notice, /updated the name/);
  state.title = 'Changed again';
  await assert.rejects(run('confirm', { id: preview.id }), /changed/);
  assert.ok(!events.some(e => e.method === 'dispatchAction'));
});

test('voice refuses a newly ambiguous name or a changed default chat, then queues a busy release once', async t => {
  const voice = { interpret: async () => ({ kind: 'tell', target: 'Lead', text: 'Later', ending: 'clear' }) };
  const f = await fixture(t, { voice });
  await f.run('connect');
  await f.run('prepare');
  f.extra = [{ ...f.state, resource: 'ahp-session:/duplicate', createdAt }];
  await assert.rejects(f.run('release'), /changed/);
  assert.equal((await f.run('state')).preview.id, undefined);
  await f.run('cancel');
  f.extra = [];
  f.state.defaultChat = other.resource;
  await assert.rejects(f.run('release'), /changed/);
  await f.run('cancel');
  assert.ok(!f.events.some(e => e.method === 'dispatchAction'));
  f.state.defaultChat = chosen.resource;
  const { preview } = await f.run('release');
  assert.equal(preview.onRelease, true);
  f.state.chats[1].status = 24;
  const queued = await f.run('confirm', { id: preview.id });
  assert.match(queued.notice, /queued/);
  await assert.rejects(f.run('confirm', { id: preview.id }), /expired/);
  assert.deepEqual(f.events.filter(e => e.method === 'dispatchAction').map(e => e.params.action.kind), ['queued']);
});

test('a missing default, a moved target, a failed chat or revoked access blocks dispatch', async t => {
  const { run, events, state } = await fixture(t);
  await run('connect');
  state.defaultChat = undefined;
  await assert.rejects(run('type', { text: 'test' }), /unambiguous/);
  await run('cancel');
  for (const change of [{ defaultChat: other.resource }, { status: 2 }, { interactivity: 'read-only' }]) {
    state.defaultChat = chosen.resource;
    state.chats[1] = { ...chosen };
    const { preview } = await run('type', { text: 'test' });
    Object.assign(change.defaultChat ? state : state.chats[1], change);
    await assert.rejects(run('confirm', { id: preview.id }), /changed/);
    await run('cancel');
  }
  assert.ok(!events.some(e => e.method === 'dispatchAction'));
});

test('a separate queued follow-up preserves existing work and a pending request for input', async t => {
  const { run, state, events } = await fixture(t);
  const existing = { id: 'first', kind: 'queued', message: { text: 'Already waiting' } };
  const request = { id: 'ask', kind: 'chatInput', chat: chosen.resource, request: { id: 'question' } };
  const activeTurn = { id: 'active', message: { text: 'In progress' }, responseParts: [] };
  state.status = 24;
  state.inputNeeded = [request];
  Object.assign(state.chats[1], { status: 56, activeTurn, queuedMessages: [existing] });
  await run('connect');
  const { preview } = await run('type', { text: 'Review later' });
  assert.equal(preview.queued, true);
  assert.equal(preview.waiting, true);
  assert.ok(!events.some(e => e.method === 'dispatchAction'));
  const { notice } = await run('confirm', { id: preview.id });
  assert.match(notice, /confirmed a queued follow-up/);
  const sent = events.filter(e => e.method === 'dispatchAction');
  assert.equal(sent.length, 1);
  const { action } = sent[0].params;
  assert.ok(action.id && action.id !== existing.id);
  assert.equal(action.type, 'chat/pendingMessageSet');
  assert.equal(action.kind, 'queued');
  assert.deepEqual(state.chats[1].queuedMessages, [existing, {
    id: action.id, kind: 'queued', message: { text: 'Review later', origin: { kind: 'user' } },
  }]);
  assert.deepEqual(state.chats[1].activeTurn, activeTurn);
  assert.deepEqual(state.inputNeeded, [request]);
});

test('a chat becoming busy after review never gets a direct turn, even on rejection or a lost echo', async t => {
  const f = await fixture(t);
  await f.run('connect');
  for (const echo of ['reject', 'lost']) {
    f.state.chats[1] = { ...chosen };
    const { preview } = await f.run('type', { text: 'After this turn' });
    assert.equal(preview.queued, false);
    f.state.chats[1].status = 8;
    f.echo = echo;
    await assert.rejects(f.run('confirm', { id: preview.id }), echo === 'reject' ? /rejected the queued/ : /unconfirmed/);
    const recovered = await f.run('state');
    assert.equal(recovered.preview.text, 'After this turn');
    assert.equal(recovered.preview.id, undefined);
    assert.equal(recovered.disconnected, echo === 'lost');
    await assert.rejects(f.run('confirm', { id: preview.id }), /expired/);
    await f.run('cancel');
  }
  const actions = f.events.filter(e => e.method === 'dispatchAction').map(e => e.params.action);
  assert.deepEqual(actions.map(a => [a.type, a.kind]), [
    ['chat/pendingMessageSet', 'queued'], ['chat/pendingMessageSet', 'queued'],
  ]);
});

test('rejected and unacknowledged deliveries are not successes and never retry', async t => {
  const f = await fixture(t);
  await f.run('connect');
  for (const echo of ['reject', 'lost']) {
    f.echo = echo;
    const { preview } = await f.run('type', { text: 'fixture' });
    await assert.rejects(f.run('confirm', { id: preview.id }), echo === 'reject' ? /rejected/ : /unconfirmed/);
    const recovered = await f.run('state');
    assert.equal(recovered.preview.text, 'fixture');
    assert.equal(recovered.preview.recipient, preview.recipient);
    assert.equal(recovered.preview.id, undefined);
    assert.equal(recovered.disconnected, echo === 'lost');
    await assert.rejects(f.run('confirm', { id: preview.id }), /expired/);
    await f.run('cancel');
  }
  assert.equal(f.events.filter(e => e.method === 'dispatchAction').length, 2);
});

test('a live socket that never echoes the dispatch times out with the draft intact', async t => {
  const f = await fixture(t);
  await f.run('connect');
  const { preview } = await f.run('type', { text: 'no echo' });
  f.echo = 'silent';
  const sent = new Promise(resolve => { f.dispatched = resolve; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const confirmation = assert.rejects(f.run('confirm', { id: preview.id }), /unconfirmed/);
  await sent;
  t.mock.timers.tick(10_001);
  await confirmation;
  assert.equal((await f.run('state')).preview.text, 'no echo');
});
