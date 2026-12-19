import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { chatReducer } from '@microsoft/agent-host-protocol';
import { WebSocketServer } from 'ws';
import { createHosts } from '../ahp.mjs';
import { Companion } from '../companion.mjs';
import { serve } from '../server.mjs';

const session = 'ahp-session:/s1';
const other = { resource: 'ahp-chat:/a', title: 'Other chat', status: 1 };
const chosen = { resource: 'ahp-chat:/b', title: 'Release', status: 33 };

async function fixture(t, { pipe, voice } = {}) {
  const server = createServer();
  const listener = new WebSocketServer({ server });
  server.listen(pipe ?? { host: '127.0.0.1', port: 0 });
  await once(listener, 'listening');
  t.after(() => { listener.close(); server.close(); });
  const state = {
    title: 'Lead', provider: 'example', lifecycle: 'ready', status: 1,
    chats: [other, { ...chosen }], defaultChat: chosen.resource,
  };
  const events = [];
  const endpoint = pipe ? undefined : `ws://127.0.0.1:${listener.address().port}`;
  const connectionToken = crypto.randomUUID();
  const host = pipe ? createHosts({}, async () => [{
    schemaVersion: 2, type: 'editor', pid: process.pid, instanceId: 'fixture', connectionToken,
    endpoint: { type: 'socket', path: pipe },
  }]) : createHosts({ Primary: endpoint });
  t.after(() => host.close());
  const app = new Companion({ host, defaultName: 'Lead', voice, desktop: Boolean(voice) });
  const run = (action, input) => app.act(action, { revision: app.revision, ...input });
  const fixture = { app, state, events, run, endpoint, echo: 'accept', extra: [] };
  listener.on('connection', (socket, request) => {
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
          ? { items: [{ ...state, resource: session, createdAt: '2026-01-01T00:00:00Z' }, ...fixture.extra] }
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

test('explicit WebSocket addresses must use loopback', () => {
  for (const url of ['ws://example.org', 'file:///example', 'http://127.0.0.1', 'ws://user@127.0.0.1', 'bad']) {
    assert.throws(() => createHosts({ Primary: url }), /loopback/);
  }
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

test('identical names and URIs on different hosts stay bound to the selected connection', async t => {
  const a = await fixture(t);
  const b = await fixture(t);
  const host = createHosts({ First: a.endpoint, Second: b.endpoint });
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
  f.extra = [{ ...f.state, resource: 'ahp-session:/duplicate' }];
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
