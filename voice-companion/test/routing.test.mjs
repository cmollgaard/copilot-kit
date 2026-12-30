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

test('clarification keeps the original body and refuses replacement commands', async () => {
  const app = new Companion();
  assert.deepEqual((await type(app, 'Tell Build: Check the release')).choices, ['windows', 'web']);
  await assert.rejects(type(app, 'Ignore the original'), UserError);
  await assert.rejects(type(app, '3'), UserError);
  const chosen = await type(app, 'two');
  assert.equal(chosen.current, 'lead');
  assert.equal(chosen.preview.text, 'Check the release');
  assert.equal(chosen.preview.recipient, 'web');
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

async function desktop(replies, { enabled = true } = {}) {
  const sessions = ['TPM', 'Design', 'Build Web', 'Build Windows'].map((title, id) => ({ title, id: String(id) }));
  const host = {
    list: async () => sessions,
    review: async s => ({ label: s.title }),
    send: async () => assert.fail('Only the native release handler may request confirmation'),
  };
  const voice = { interpret: async () => replies.shift() };
  const app = new Companion({ desktop: enabled, host, voice });
  await act(app, 'connect');
  return app;
}

const spoken = (kind, target = '', text = '', ending = 'clear') => ({ kind, target, text, ending });

test('desktop stills require both the enabled shortcut and the matching hold', async () => {
  const app = await desktop([]);
  const clips = [];
  app.shortcut = { enabled: false, save(value) { this.enabled = value; } };
  app.voice.interpret = clip => { clips.push(clip); return spoken('cancel'); };
  const input = { audio: 'clip', image: 'window', windowHold: true };
  await act(app, 'prepare');
  await assert.rejects(act(app, 'voice', input), /unavailable/);
  await act(app, 'release', input);
  await act(app, 'prepare', { windowShortcut: true });
  await act(app, 'release', { ...input, windowHold: false });
  await act(app, 'release', input);
  await act(app, 'prepare', { windowShortcut: false });
  await act(app, 'release', input);
  assert.deepEqual(clips, [{ audio: 'clip' }, { audio: 'clip' }, input, { audio: 'clip' }]);
});

test('a spoken discard overrides a switch, tell or choice, but not a mention in the body', async () => {
  const app = await desktop([
    spoken('switch', 'Design', '', 'discard'), spoken('tell', 'Design', 'Check this', 'discard'),
    spoken('tell', 'Build', 'Check this'), spoken('choose', 'two', '', 'discard'),
    spoken('tell', 'Design', 'Please do not discard the patch'),
    spoken('message', '', 'Explain the word discard.', 'literal'),
  ]);
  await act(app, 'prepare');
  for (let n = 0; n < 4; n++) {
    const result = await act(app, 'release');
    assert.equal(result.current, '0');
    assert.equal(result.preview, undefined);
    assert.deepEqual(result.choices, n === 2 ? ['2', '3'] : undefined);
  }
  const { preview } = await act(app, 'release');
  assert.equal(preview.text, 'Please do not discard the patch');
  assert.equal(preview.recipient, '1');
  assert.equal(preview.onRelease, true);
  await act(app, 'cancel');
  assert.equal((await act(app, 'release')).preview.text, 'Explain the word discard.');
});

test('unclear or conflicting endings never advance a message, destination or pending choice', async () => {
  const app = await desktop([
    spoken('tell', 'Build', 'Pending'), spoken('choose', 'one', '', 'unclear'),
    spoken('message', '', 'Check it discard'), spoken('message', '', 'Tell unknown to review'),
    { kind: 'message', text: 'Missing ending', target: '' }, spoken('unclear'),
  ]);
  await act(app, 'prepare');
  await act(app, 'release');
  for (let n = 0; n < 5; n++) {
    await assert.rejects(act(app, 'release'), /Unclear/);
    assert.equal(app.view().choices, undefined);
    assert.equal(app.view().preview, undefined);
    assert.equal(app.current, '0');
  }
});

test('only prepared desktop speech can advance a voice draft, never a typed choice or stale menu', async t => {
  const browser = await desktop([], { enabled: false });
  await assert.rejects(act(browser, 'prepare'), /unavailable/);
  await assert.rejects(act(browser, 'release'), /unavailable/);
  const app = await desktop([
    spoken('switch', 'Design'), spoken('back'), spoken('choose', '1'), spoken('tell', 'Build', 'Review only'), undefined,
  ]);
  await assert.rejects(act(app, 'release'), /unavailable/);
  await act(app, 'prepare');
  assert.equal((await act(app, 'release')).current, '1');
  assert.equal((await act(app, 'release')).current, '0');
  await type(app, 'Tell Build: typed');
  assert.notEqual((await act(app, 'release')).preview.onRelease, true);
  await act(app, 'cancel');
  t.mock.timers.enable({ apis: ['Date'] });
  const pending = await act(app, 'release');
  t.mock.timers.tick(1_000);
  const tap = await act(app, 'release');
  assert.deepEqual(tap.choices, pending.choices);
  assert.equal(tap.pendingText, 'Review only');
  assert.equal(tap.preview, undefined);
  t.mock.timers.tick(119_001);
  await assert.rejects(act(app, 'release'), /expired/);
  assert.equal(app.view().choices, undefined);
  assert.equal(app.view().preview, undefined);
});

test('voice Tell and Switch choices expire for buttons, typed names and speech, but cancel stays available', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  for (const command of [spoken('tell', 'Build', 'Review only'), spoken('switch', 'Build')]) {
    const replies = Array(6).fill(command);
    const app = await desktop(replies);
    await act(app, 'prepare');
    for (const choice of ['2', 'Build Web', 'speech']) {
      assert.deepEqual((await act(app, 'release')).choices, ['2', '3']);
      t.mock.timers.tick(choice === 'Build Web' ? 120_001 : 120_000);
      await assert.rejects(choice === 'speech' ? act(app, 'release') : type(app, choice), /expired/);
      assert.equal(app.view().choices, undefined);
      assert.equal(app.view().preview, undefined);
      assert.equal(app.current, '0');
    }
    assert.equal(replies.length, 3);
    for (const cancel of [() => type(app, 'cancel'), () => act(app, 'cancel')]) {
      await act(app, 'release');
      t.mock.timers.tick(120_000);
      assert.equal((await cancel()).choices, undefined);
    }
    await act(app, 'release');
    t.mock.timers.tick(119_999);
    const chosen = await type(app, '2');
    assert.equal(chosen.preview?.recipient ?? chosen.current, '3');
    assert.notEqual(chosen.preview?.onRelease, true);
  }
});

test('a spoken choice that finishes interpreting at the deadline cannot switch recipients', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const app = await desktop([spoken('switch', 'Build'), spoken('choose', '1')]);
  await act(app, 'prepare');
  await act(app, 'release');
  const picking = act(app, 'release');
  t.mock.timers.tick(120_000);
  await assert.rejects(picking, /expired/);
  assert.equal(app.current, '0');
  assert.equal(app.view().choices, undefined);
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
  const host = { loadLabel: 'Load fixture', list: async () => { throw new UserError('No host'); } };
  const app = new Companion({ host, voice: { interpret: async () => { calls++; } } });
  assert.deepEqual(app.view().sessions, []);
  assert.equal(app.view().current, null);
  assert.equal(app.view().tpm, null);
  await assert.rejects(type(app, 'Tell TPM: hello'), /Load fixture/);
  await assert.rejects(act(app, 'connect'), /No host/);
  await assert.rejects(type(app, 'Tell TPM: hello'), /Load fixture/);
  await assert.rejects(act(app, 'voice'), /Load fixture/);
  host.list = async () => [];
  await act(app, 'connect');
  await assert.rejects(type(app, 'Tell TPM: hello'), /no available sessions/i);
  await assert.rejects(act(app, 'voice'), /no available sessions/i);
  host.list = async () => [{ id: 'actual', title: 'TPM' }];
  await act(app, 'connect');
  host.disconnected = true;
  await assert.rejects(act(app, 'voice'), /disconnected/i);
  assert.equal(calls, 0);
  assert.equal(app.view().preview, undefined);
});

test('disconnecting blocks stale recipients and consumes an outstanding approval without dispatch', async () => {
  const host = {
    list: async () => [{ id: 'local', title: 'TPM' }],
    review: async () => ({ label: 'Test chat' }),
    send: async () => assert.fail('Unexpected send'),
  };
  const app = new Companion({ host });
  await act(app, 'connect');
  const { preview } = await type(app, 'Hold this draft');
  host.disconnected = true;
  await assert.rejects(act(app, 'confirm', { id: preview.id }), /disconnected/);
  assert.equal(app.view().preview.text, 'Hold this draft');
  assert.equal(app.view().preview.id, undefined);
  await act(app, 'cancel');
  await assert.rejects(type(app, 'Another message'), /disconnected/);
  assert.equal(app.view().preview, undefined);
});

test('live preview binds the chosen session, chat and text and is single use even on failure', async () => {
  const list = [{ id: 'x', title: 'Lead' }, { id: 'y', title: 'Lead' }];
  const sent = [];
  const chat = { label: 'Launch' };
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
