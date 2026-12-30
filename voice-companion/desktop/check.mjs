import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Companion } from '../companion.mjs';
import { Outbox } from '../outbox/store.mjs';
import { windowShortcut } from '../outbox/windows.mjs';
import { UserError } from '../routing.mjs';
import { serve } from '../server.mjs';
import { Voice } from '../voice.mjs';
import { header, sampleRate } from '../web/wave.mjs';
import { runDesktop } from './launch.mjs';

// The desktop synthesizes these utterances locally. Stub only the model replies and destination.
const replies = [
  ['message', '', 'Check'],
  ['tell', 'Design', 'Review the plan'],
  ['message', '', 'Review this window', 'clear', true],
  ['switch', 'Design', '', 'discard', true],
  ['message', '', 'Audio only'],
  ['message', '', 'Slow window'],
  ['tell', 'Build', 'Check the release'],
  ['choose', '2', '', 'discard'],
  ['tell', 'Build', 'Do not discard the patch'],
  ['choose', '2', ''],
  ['message', '', 'An unclear ending', 'unclear'],
  ['message', '', 'Only once'],
  ['message', '', 'Hold locally', 'clear', true],
];
const deliveries = [];
const voice = new Voice();
voice.client = {
  rpc: { user: { settings: { get: async () => ({ settings: { telemetry: { value: null } } }) } } },
  async createSession(options) {
    options.state.createSessionFsProvider();
    return {
      rpc: {
        remote: { async disable() {} },
        managedSettings: { get: async () => ({ failClosed: false, managedKeys: [] }) },
      },
      async sendAndWait(request) {
        const [kind, target, text, ending = 'clear', picture] = replies.shift();
        assert.equal(request.attachments.length, picture ? 2 : 1);
        if (picture) {
          const still = request.attachments[1];
          assert.equal(still.mimeType, 'image/jpeg');
          assert.ok(still.data.startsWith('/9j/') && still.data.length < 3_000_000);
        }
        const [audio] = request.attachments;
        assert.equal(audio.mimeType, 'audio/wav');
        const clip = Buffer.from(audio.data, 'base64');
        const samples = (clip.length - 44) / 2;
        assert.ok(samples >= sampleRate && clip.subarray(44).some(Boolean));
        assert.deepEqual(clip.subarray(0, 44), Buffer.from(header(samples)));
        assert.ok(request.responseSchema.required.includes('ending'));
        assert.doesNotMatch(request.prompt, /Fixture only|Build Web/);
        if (text === 'Check') assert.equal(samples, sampleRate);
        return { data: { content: JSON.stringify({ kind, target, text, ending }) } };
      },
      async disconnect() {},
    };
  },
  async stop() { return []; },
};
let loads = 0, reviewed;
const outbox = new Outbox(':memory:');
const env = { LOCALAPPDATA: await mkdtemp(join(tmpdir(), 'kit-voice-check-')) };
const service = await serve(new Companion({
  desktop: true, voice, shortcut: windowShortcut(env),
  host: {
    label: 'Fixture hosts', loadLabel: 'Load fixture sessions', disconnected: false,
    canWait: session => session?.id === 'TPM',
    async list() {
      loads++;
      return ['TPM', 'Design', 'Build Windows', 'Build Web'].map(title =>
        ({ id: title, title, detail: 'Fixture only' }));
    },
    async review(session) {
      const review = { label: 'Fixture chat', queued: session.title === 'Build Web', offline: 'waiting' };
      reviewed = { session, review };
      return review;
    },
    async send(session, review, text) {
      assert.equal(review, reviewed.review);
      assert.equal(session, reviewed.session);
      if (this.disconnected) {
        const item = outbox.approve({ destination: 'stub', peer: 'fixture', code: '123abc' }, text);
        assert.deepEqual(Object.keys(outbox.read(item.id)).sort(), ['id', 'target', 'text']);
        return item.state;
      }
      deliveries.push([session.title, text]);
      if (text === 'Only once') {
        this.disconnected = true;
        throw new UserError('Delivery unconfirmed. Check the chat.');
      }
      return review.queued ? 'queued' : 'started';
    },
    async close() {},
  },
}), { outbox });
try {
  await runDesktop(service, true);
  const fresh = new Companion({ desktop: true, shortcut: windowShortcut(env) });
  assert.equal(fresh.view().windowShortcut, true);
  assert.ok(!fresh.voiceReady);
  assert.equal(loads, 1);
  assert.equal(replies.length, 0);
  assert.deepEqual(outbox.list(), []);
  assert.deepEqual(deliveries, [
    ['TPM', 'Check'], ['Design', 'Review the plan'], ['TPM', 'Review this window'], ['TPM', 'Audio only'],
    ['TPM', 'Slow window'], ['Build Web', 'Do not discard the patch'], ['TPM', 'Only once'],
  ]);
  console.log('Generated speech passed through WebView. Fake model and host only, no devices or retries.');
} finally {
  await service.close();
  await rm(env.LOCALAPPDATA, { recursive: true, maxRetries: 3 });
}
