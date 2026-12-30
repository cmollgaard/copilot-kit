import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgePackage } from '../desktop/launch.mjs';
import lock from '../package-lock.json' with { type: 'json' };
import { launchOptions, serve } from '../server.mjs';
import { Companion } from '../companion.mjs';

test('launcher checks pinned packages and the native runtime regardless of flag order', async t => {
  const root = await mkdtemp(join(tmpdir(), 'companion-launch-'));
  t.after(() => rm(root, { recursive: true }));
  const install = async (...args) => (await launchOptions(args, root)).install;
  assert.equal(await install('--open', '--install'), undefined);
  assert.equal(await install('--no-open', '--typed'), '--omit=optional');
  await assert.rejects(install('--typed', '--live'), /Use start/);
  await assert.rejects(install('--nuget-org', '--typed'), /Use start/);
  for (const [path, { version }] of Object.entries(lock.packages)) {
    if (!path) continue;
    await mkdir(join(root, path), { recursive: true });
    await writeFile(join(root, path, 'package.json'), JSON.stringify({ version }));
  }
  assert.equal(await install('--typed'), undefined);
  assert.equal(await install('--nuget-org', '--overlay'), '--include=optional');
  const platform = `${process.platform}-${process.arch}`;
  const sdk = join(root, 'node_modules', '@microsoft', `copilot-sdk-${platform}`);
  const native = join(sdk, 'prebuilds', platform);
  await mkdir(native, { recursive: true });
  await writeFile(join(native, process.platform === 'win32' ? 'copilot-runtime.exe' : 'copilot-runtime'), '');
  assert.equal(await install('--live'), '--include=optional');
  await writeFile(join(native, 'runtime.node'), '');
  assert.equal(await install('--open', '--live'), undefined);
  await writeFile(join(sdk, 'package.json'), '{"version":"2.0.13"}');
  assert.equal(await install('--open', '--overlay'), '--include=optional');
  assert.equal(await install('--typed'), undefined);
  await rm(join(root, 'node_modules', 'ws', 'package.json'));
  assert.equal(await install('--open', '--typed'), '--omit=optional');
});

test('missing or altered local WebView2 packages never fall back to the public feed', async t => {
  const cache = await mkdtemp(join(tmpdir(), 'companion-package-'));
  t.after(() => rm(cache, { recursive: true }));
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('Unexpected public download'));
  const env = { NUGET_PACKAGES: cache };
  await assert.rejects(bridgePackage(env, false), /VOICE_WEBVIEW2_NUPKG/);
  env.VOICE_WEBVIEW2_NUPKG = join(cache, 'fixture.nupkg');
  await assert.rejects(bridgePackage(env, true), /Cannot read/);
  await writeFile(env.VOICE_WEBVIEW2_NUPKG, 'wrong package');
  await assert.rejects(bridgePackage(env, true), /verification failed/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('browser launch is single-use, short-lived and never puts API access in public assets', async t => {
  const service = await serve(new Companion());
  const { origin } = service;
  t.after(service.close);
  const next = () => `Bearer ${new URL(service.browserLink()).hash.slice(1)}`;
  const post = (path, authorization, from = origin, action = 'state') => fetch(origin + path, {
    method: 'POST', headers: { origin: from, 'content-type': 'application/json', ...(authorization && { authorization }) },
    body: JSON.stringify({ action, revision: 0 }),
  });
  const ticket = next();
  for (const path of ['/', '/app.mjs']) {
    const page = await fetch(origin + path);
    assert.equal(page.headers.get('set-cookie'), null);
    const text = await page.text();
    assert.ok(!text.includes(ticket.slice(7)) && !text.includes(service.authorization.slice(7)));
  }
  for (const action of ['state', 'health', 'outboxText', 'cancelDelivery', 'confirm', 'release', 'stop']) {
    assert.equal((await post('/api', undefined, origin, action)).status, 403);
  }
  assert.equal((await post('/api', ticket)).status, 403);
  assert.equal((await post('/open', ticket, 'https://example.org')).status, 403);
  assert.equal((await post('/open', 'Bearer invalid')).status, 403);
  const grant = await post('/open', ticket);
  assert.equal(grant.status, 200);
  assert.equal(grant.headers.get('cache-control'), 'no-store');
  const credential = await grant.text();
  assert.ok(credential !== ticket);
  assert.equal((await post('/open', ticket)).status, 403);
  assert.equal((await post('/api', credential)).status, 200);
  assert.equal((await post('/api', credential, 'https://example.org')).status, 403);
  const second = await serve(new Companion({ desktop: true }));
  t.after(second.close);
  assert.throws(() => second.browserLink(), /tray/);
  assert.equal((await post('/api', second.authorization)).status, 403);
  assert.equal((await post('/open', next())).status, 200);
  assert.equal((await post('/api', credential)).status, 403);
  t.mock.timers.enable({ apis: ['Date'] });
  const expired = next();
  t.mock.timers.tick(30_000);
  assert.equal((await post('/open', expired)).status, 403);
});

test('offline UI serves only public assets, rejects foreign origins and cannot use live controls', async t => {
  const { origin, close, authorization } = await serve(new Companion());
  t.after(close);
  const home = await fetch(origin);
  assert.match(home.headers.get('permissions-policy'), /microphone=\(\)/);
  assert.equal((await fetch(`${origin}/ahp.mjs`)).status, 404);
  assert.equal((await fetch(`${origin}/voice.mjs`)).status, 404);
  const post = (input, from = origin) => fetch(`${origin}/api`, {
    method: 'POST', headers: { origin: from, authorization, 'content-type': 'application/json' }, body: JSON.stringify(input),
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
  const { origin, close, authorization } = await serve(new Companion({ host }));
  t.after(close);
  for (const input of [{ action: 'connect', revision: 0 }, { action: 'type', revision: 1, text: 'Hi' }]) {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, authorization, 'content-type': 'application/json' }, body: JSON.stringify(input),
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
  const { origin, close, authorization } = await serve(app);
  t.after(close);
  const post = async action => {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, authorization, 'content-type': 'application/json' }, body: JSON.stringify({ action }),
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
  const { origin, close, authorization } = await serve(app);
  t.after(close);
  const health = async () => {
    const response = await fetch(`${origin}/api`, {
      method: 'POST', headers: { origin, authorization, 'content-type': 'application/json' }, body: '{"action":"health"}',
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
  const { origin, close, authorization } = await serve(app);
  t.after(() => assert.rejects(close(), /private failure/));
  const stop = () => fetch(`${origin}/api`, {
    method: 'POST', headers: { origin, authorization, 'content-type': 'application/json' },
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
