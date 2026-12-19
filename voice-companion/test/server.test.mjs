import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '../server.mjs';
import { Companion } from '../companion.mjs';

test('offline UI serves only public assets, rejects foreign origins and cannot use live controls', async t => {
  const { origin, close } = await serve(new Companion());
  t.after(close);
  const home = await fetch(origin);
  assert.match(home.headers.get('permissions-policy'), /microphone=\(\)/);
  assert.equal((await fetch(`${origin}/ahp.mjs`)).status, 404);
  assert.equal((await fetch(`${origin}/voice.mjs`)).status, 404);
  const post = (input, from = origin) => fetch(`${origin}/api`, {
    method: 'POST', headers: { origin: from, 'content-type': 'application/json' }, body: JSON.stringify(input),
  });
  assert.equal((await post({ action: 'state' }, 'https://example.org')).status, 403);
  const { state } = await (await post({ action: 'state' })).json();
  assert.equal(state.canRecord, false);
  assert.equal(state.canConnect, false);
  const { state: next } = await (await post({ action: 'type', revision: state.revision, text: 'Tell Design: check' })).json();
  assert.equal(next.preview.recipient, 'design');
  const { state: done } = await (await post({ action: 'confirm', revision: next.revision, id: next.preview.id })).json();
  assert.match(done.notice, /Nothing sent/);
  const oversized = await post({ action: 'type', revision: done.revision, text: ' '.repeat(65_536) + 'hello' });
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /Shorten the message/);
  for (const action of ['connect', 'voice', 'release']) {
    const { state } = await (await post({ action: 'state' })).json();
    const blocked = await post({ action, revision: state.revision });
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json()).error, /unavailable/);
  }
});

test('HTTP errors and session views do not expose private URLs or raw integration errors', async t => {
  const host = {
    list: async () => [{ id: 'example', title: 'TPM', resource: 'private-session-uri' }],
    review: async () => { throw new Error('private-error'); },
    close: async () => {},
  };
  const { origin, close } = await serve(new Companion({ host }));
  t.after(close);
  for (const input of [{ action: 'connect', revision: 0 }, { action: 'type', revision: 1, text: 'Hi' }]) {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(input),
    });
    assert.equal(response.status, input.action === 'connect' ? 200 : 500);
    assert.doesNotMatch(await response.text(), /private-/);
  }
});

test('status during and after a failed confirmation does not repeat it or expose the draft', async t => {
  const dispatch = Promise.withResolvers();
  let attempts = 0;
  const host = {
    list: async () => [{ id: 'local', title: 'TPM' }],
    review: async () => ({ label: 'Test chat' }),
    send() { attempts++; return dispatch.promise; },
    async close() {},
  };
  const app = new Companion({ host });
  const { origin, close } = await serve(app);
  t.after(close);
  const post = async action => {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ action }),
    });
    return response.json();
  };
  await app.act('connect', { revision: 0 });
  const { preview } = await app.act('type', { revision: 1, text: 'Private draft' });
  const confirmation = app.act('confirm', { revision: 2, id: preview.id });
  const pending = await post('health');
  assert.deepEqual(pending.activity, { step: 'confirm', status: 'waiting' });
  assert.doesNotMatch(JSON.stringify(pending), /Private draft/);
  assert.equal((await post('state')).state.preview.id, undefined);
  dispatch.reject(new Error('Private detail'));
  await assert.rejects(confirmation);
  const failed = await post('health');
  assert.deepEqual(failed.activity, { step: 'confirm', status: 'failed' });
  assert.doesNotMatch(JSON.stringify(failed), /Private/);
  const { state } = await post('state');
  assert.equal(state.preview.text, 'Private draft');
  assert.equal(state.preview.id, undefined);
  assert.equal(state.revision, 3);
  assert.equal(attempts, 1);
});

test('checking status during and after a failed interpretation does not repeat it or expose content', async t => {
  const clip = Promise.withResolvers();
  let calls = 0;
  const app = new Companion({ voice: {
    interpret() { calls++; return clip.promise; },
    async close() {},
  } });
  const { origin, close } = await serve(app);
  t.after(close);
  const health = async () => {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{"action":"health"}',
    });
    return response.json();
  };
  const pending = app.act('voice', { revision: 0, audio: 'private-clip' });
  assert.deepEqual((await health()).activity, { step: 'voice', status: 'waiting' });
  clip.reject(new Error('private failure'));
  await assert.rejects(pending);
  const failed = await health();
  assert.deepEqual(failed.activity, { step: 'voice', status: 'failed' });
  assert.doesNotMatch(JSON.stringify(failed), /private/);
  assert.equal(app.revision, 1);
  assert.equal(calls, 1);
});

test('Stop protects pending work and surfaces cleanup failures without exposing details', async t => {
  const host = {
    list: async () => [{ id: 'design', title: 'Design' }],
    review: async () => ({ label: 'Release' }),
    close: async () => { throw new Error('private failure'); },
  };
  const app = new Companion({ host });
  const { origin, close } = await serve(app);
  t.after(() => assert.rejects(close(), /private failure/));
  const stop = () => fetch(`${origin}/api`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'stop', revision: app.revision }),
  });
  await app.act('connect', { revision: 0 });
  await app.act('type', { text: 'Tell Design: review', revision: app.revision });
  assert.equal((await stop()).status, 400);
  await app.act('cancel', { revision: app.revision });
  const response = await stop();
  assert.equal(response.status, 500);
  const result = await response.json();
  assert.equal(result.stopped, false);
  assert.match(result.error, /Shutdown incomplete/);
  assert.doesNotMatch(result.error, /private/);
});
