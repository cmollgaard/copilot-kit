import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chatReducer } from '@microsoft/agent-host-protocol';
import { WebSocketServer } from 'ws';
import { createHosts } from '../ahp.mjs';
import { Companion } from '../companion.mjs';
import { endpointSource } from '../endpoints.mjs';
import { serve } from '../server.mjs';

const session = 'ahp-session:/s1';
const createdAt = '2026-01-01T00:00:00Z';
const other = { resource: 'ahp-chat:/a', title: 'Other chat', status: 1 };
const chosen = { resource: 'ahp-chat:/b', title: 'Release', status: 33 };
const configured = env => createHosts(endpointSource(env, {
  discover: () => assert.fail('Configured hosts must not invoke editor discovery'),
}));

async function fixture(t, { pipe, voice, port = 0 } = {}) {
  const server = createServer();
  const listener = new WebSocketServer({ server });
  server.listen(pipe ?? { host: '127.0.0.1', port });
  await once(listener, 'listening');
  t.after(() => { listener.close(); if (server.listening) server.close(); });
  const state = {
    title: 'Lead', provider: 'example', lifecycle: 'ready', status: 1,
    chats: [other, { ...chosen }], defaultChat: chosen.resource,
  };
  const events = [];
  const endpoint = pipe ? undefined : `ws://127.0.0.1:${listener.address().port}`;
  const connectionToken = crypto.randomUUID();
  const editor = {
    schemaVersion: 2, type: 'editor', pid: process.pid, instanceId: 'fixture', connectionToken,
    endpoint: { type: 'socket', path: pipe },
  };
  const host = pipe ? createHosts(endpointSource({}, { discover: () => [editor] }))
    : configured({ VOICE_AHP_URL: endpoint });
  t.after(() => host.close());
  const app = new Companion({ host, defaultName: 'Lead', voice, desktop: Boolean(voice) });
  const run = (action, input) => app.act(action, { revision: app.revision, ...input });
  const fixture = { app, state, events, run, endpoint, editor, server, echo: 'accept', extra: [] };
  listener.on('connection', (socket, request) => {
    fixture.socket = socket;
    if (pipe) assert.ok(new URL(request.url, 'ws://localhost').searchParams.get('tkn') === connectionToken);
    const emit = message => socket.send(JSON.stringify({ jsonrpc: '2.0', ...message }));
    let clientId;
    socket.on('message', data => {
      const { id, method, params } = JSON.parse(data);
      events.push({ method, params });
      const { channel } = params;
      if (method === 'initialize') {
        clientId = params.clientId;
        assert.equal(channel, 'ahp-root://');
        assert.ok(params.protocolVersions.includes('0.9.0'));
        emit({ id, result: { protocolVersion: '0.9.0', snapshots: [], serverSeq: 0 } });
      } else if (method === 'listSessions') {
        assert.equal(channel, 'ahp-root://');
        emit({ id, result: params.cursor
          ? { items: [{ ...state, resource: session, createdAt }, ...fixture.extra], nextCursor: fixture.nextCursor }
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

test('only trusted loopback endpoints with distinct labels can replace local discovery', () => {
  for (const url of ['ws://example.org', 'file:///example', 'http://127.0.0.1', 'ws://user@127.0.0.1',
    'ws://127.0.0.1/#part', 'bad', '']) {
    assert.throws(() => configured({ VOICE_AHP_URL: url }), /loopback/);
  }
  const url = 'wss://[::1]:443/host';
  assert.doesNotThrow(() => configured({ VOICE_AHP_URL_WORK_2: url }));
  assert.throws(() => configured({ VOICE_AHP_URL: url, VOICE_AHP_URL_PRIMARY: url }), /distinct label/);
  assert.throws(() => configured({ VOICE_AHP_URL_2: url }), /label/);
  assert.throws(() => endpointSource({ VOICE_AHP_URL_WORK: url, VOICE_TPM_SESSION: session }, { desktop: true }),
    /requires local VS Code/);
});

test('the HTTP preview and confirmation reach only the reviewed Windows pipe chat', {
  skip: process.platform !== 'win32',
}, async t => {
  const pipe = String.raw`\\.\pipe\vscode-agent-host-fixture-${crypto.randomUUID()}`;
  const { app, events } = await fixture(t, { pipe });
  const { origin, close } = await serve(app);
  t.after(close);
  const post = async (action, fields) => {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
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

test('a desktop pin requires the exact local session, title and writable chat, and never follows a new pipe', {
  skip: process.platform !== 'win32',
}, async t => {
  const pipe = () => String.raw`\\.\pipe\vscode-agent-host-fixture-${crypto.randomUUID()}`;
  const a = await fixture(t, { pipe: pipe() });
  const b = await fixture(t, { pipe: pipe() });
  let editors = [a.editor];
  const host = createHosts(endpointSource({ VOICE_TPM_SESSION: session }, {
    desktop: true, discover: () => editors,
  }));
  t.after(() => host.close());
  const app = new Companion({ desktop: true, host, defaultName: 'Lead' });
  const load = () => app.act('connect', { revision: app.revision });
  editors = [a.editor, { ...b.editor, connectionToken: undefined }];
  await assert.rejects(load(), /Incomplete/);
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
  const closed = once(a.socket, 'close');
  a.socket.close();
  await closed;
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
