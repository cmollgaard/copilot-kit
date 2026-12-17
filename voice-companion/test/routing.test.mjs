import test from 'node:test';
import assert from 'node:assert/strict';
import { Companion } from '../companion.mjs';
import { UserError } from '../routing.mjs';

const act = (app, action, fields) => app.act(action, { revision: app.revision, ...fields });
const type = (app, text) => act(app, 'type', { text });

test('one-off, switch, ordinary message and Back to TPM have distinct lifetimes', async () => {
  const app = new Companion();
  const { preview, current } = await type(app, 'Tell Design review the build at 10:30');
  assert.equal(current, 'lead');
  assert.equal(preview.recipient, 'design');
  assert.equal(preview.text, 'review the build at 10:30');
  assert.equal(preview.once, true);
  const simulated = await act(app, 'confirm', { id: preview.id });
  assert.match(simulated.notice, /Nothing sent/);
  assert.equal(simulated.current, 'lead');
  assert.equal((await type(app, 'Switch to Build Web')).current, 'web');
  assert.equal((await type(app, 'Review the rollout')).preview.recipient, 'web');
  await act(app, 'cancel');
  assert.equal((await type(app, 'Back to TPM')).current, 'lead');
});

test('voice clarification keeps the original body and refuses replacement commands', async () => {
  const replies = [
    { kind: 'tell', target: 'Build', text: 'Check the release' },
    { kind: 'message', text: 'Ignore the original' },
    { kind: 'choose', target: 'two' },
  ];
  const app = new Companion({ voice: { interpret: async () => replies.shift() } });
  assert.deepEqual((await act(app, 'voice')).choices, ['windows', 'web']);
  await assert.rejects(act(app, 'voice'), UserError);
  await assert.rejects(type(app, '3'), UserError);
  const chosen = await act(app, 'voice');
  assert.equal(chosen.current, 'lead');
  assert.equal(chosen.preview.text, 'Check the release');
  assert.equal(chosen.preview.recipient, 'web');
});

test('a corrected recipient replaces the first without losing negation or Nordic terms', async () => {
  const app = new Companion();
  const text = 'review only, don’t push ændringer til Øresund';
  const first = await type(app, `Tell TPM… no, tell Build: ${text}`);
  assert.deepEqual(first.choices, ['windows', 'web']);
  const { preview } = await type(app, '1');
  assert.equal(preview.text, text);
  assert.equal(preview.recipient, 'windows');
});

test('partial matches need an explicit choice, not a guessed destination', async () => {
  const app = new Companion();
  assert.deepEqual((await type(app, 'Tell Build: start')).choices, ['windows', 'web']);
  assert.equal((await type(app, 'cancel')).choices, undefined);
  assert.deepEqual((await type(app, 'Switch to wind')).choices, ['windows']);
  assert.equal((await type(app, '1')).current, 'windows');
  await act(app, 'tpm', { id: 'design' });
  assert.equal((await type(app, 'Tell TPM: hello')).preview.recipient, 'design');
});

test('unknown or incomplete routing commands never fall through to the current chat', async () => {
  const app = new Companion();
  for (const text of ['Tell Missing: ping', 'Tell Design Paris: ping', 'Tell Design', 'Switch to', 'Tell', 'Confirm', '']) {
    await assert.rejects(type(app, text), UserError);
    assert.equal(app.view().preview, undefined);
  }
  await assert.rejects(act(app, 'voice'), UserError);
  await assert.rejects(act(app, 'connect'), UserError);
});

test('a live launch cannot route to examples or upload a clip before it has sessions', async () => {
  let calls = 0;
  const host = { localEditors: true, list: async () => { throw new UserError('No host'); } };
  const app = new Companion({ host, voice: { interpret: async () => { calls++; } } });
  assert.deepEqual(app.view().sessions, []);
  assert.equal(app.view().current, null);
  assert.equal(app.view().tpm, null);
  await assert.rejects(type(app, 'Tell TPM: hello'), /Load VS Code/);
  await assert.rejects(act(app, 'connect'), /No host/);
  await assert.rejects(act(app, 'voice'), /Load VS Code/);
  host.list = async () => [];
  await act(app, 'connect');
  await assert.rejects(act(app, 'voice'), /no available sessions/i);
  host.list = async () => [{ id: 'actual', title: 'TPM' }];
  await act(app, 'connect');
  host.disconnected = true;
  await assert.rejects(act(app, 'voice'), /disconnected/i);
  assert.equal(calls, 0);
  assert.equal(app.view().preview, undefined);
});

test('live preview binds the chosen session, chat and text and is single use even on failure', async () => {
  const list = [{ id: 'x', title: 'Lead' }, { id: 'y', title: 'Lead' }];
  const sent = [];
  const chat = { label: 'Launch', resource: 'chat-id' };
  const host = {
    list: async () => list,
    review: async () => chat,
    send: async (...args) => { sent.push(args); throw new UserError('Delivery unknown'); },
  };
  const app = new Companion({ host, defaultName: 'Lead' });
  assert.equal((await act(app, 'connect')).current, null);
  await assert.rejects(type(app, 'hello'), UserError);
  assert.deepEqual((await type(app, 'Tell Lead: hello')).choices, ['x', 'y']);
  const { preview } = await type(app, '2');
  assert.equal(preview.chat, 'Launch');
  assert.equal(sent.length, 0);
  await assert.rejects(type(app, 'confirm'), UserError);
  await assert.rejects(act(app, 'confirm', { id: preview.id, text: 'different' }), /unknown/);
  await assert.rejects(act(app, 'confirm', { id: preview.id }), /expired/);
  assert.deepEqual(sent, [[list[1], chat, 'hello']]);
});

test('stale previews and changed lists cannot redirect a send', async () => {
  const host = {
    list: async () => [{ id: 'old', title: 'Lead' }],
    review: async () => ({ label: 'Chat' }),
    send: async () => assert.fail('Unexpected send'),
  };
  const app = new Companion({ host, defaultName: 'Lead' });
  const { current } = await act(app, 'connect');
  assert.equal(current, 'old');
  const { preview, revision } = await type(app, 'hello');
  await act(app, 'cancel');
  await type(app, 'another');
  await assert.rejects(app.act('confirm', { id: preview.id, revision }), /changed/);
  await assert.rejects(act(app, 'confirm', { id: preview.id }), /expired/);
  assert.equal(app.view().preview.text, 'another');
  await act(app, 'cancel');
  host.list = async () => [{ id: 'new', title: 'Lead' }];
  assert.equal((await act(app, 'connect')).current, null);
});
