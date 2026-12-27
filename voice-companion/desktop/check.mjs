import assert from 'node:assert/strict';
import { Companion } from '../companion.mjs';
import { Outbox } from '../outbox/store.mjs';
import { UserError } from '../routing.mjs';
import { serve } from '../server.mjs';
import { Voice } from '../voice.mjs';
import { header, sampleRate } from '../web/wave.mjs';
import { runDesktop } from './launch.mjs';

// The desktop synthesizes these utterances locally. Stub only the model replies and destination.
const replies = [
  ['message', '', 'Check'],
  ['tell', 'Design', 'Review the plan'],
  ['switch', 'Design', '', 'discard'],
  ['tell', 'Build', 'Check the release'],
  ['choose', '2', '', 'discard'],
  ['tell', 'Build', 'Do not discard the patch'],
  ['choose', '2', ''],
  ['message', '', 'An unclear ending', 'unclear'],
  ['message', '', 'Only once'],
  ['message', '', 'Hold locally'],
];
const deliveries = [];
const voice = new Voice();
voice.client = {
  async createSession() {
    return {
      async sendAndWait(request) {
        assert.equal(request.attachments.length, 1);
        const [audio] = request.attachments;
        assert.equal(audio.mimeType, 'audio/wav');
        const clip = Buffer.from(audio.data, 'base64');
        const samples = (clip.length - 44) / 2;
        assert.ok(samples >= sampleRate && clip.subarray(44).some(Boolean));
        assert.deepEqual(clip.subarray(0, 44), Buffer.from(header(samples)));
        assert.ok(request.responseSchema.required.includes('ending'));
        assert.doesNotMatch(request.prompt, /Fixture only|Build Web/);
        const [kind, target, text, ending = 'clear'] = replies.shift();
        if (text === 'Check') assert.equal(samples, sampleRate);
        return { data: { content: JSON.stringify({ kind, target, text, ending }) } };
      },
      async disconnect() {},
    };
  },
  async deleteSession() {},
  async stop() { return []; },
};
let loads = 0, reviewed;
const outbox = new Outbox(':memory:');
const service = await serve(new Companion({
  desktop: true, voice,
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
  await runDesktop(service.origin, true);
  assert.equal(loads, 1);
  assert.equal(replies.length, 0);
  assert.deepEqual(outbox.list(), []);
  assert.deepEqual(deliveries, [
    ['TPM', 'Check'], ['Design', 'Review the plan'], ['Build Web', 'Do not discard the patch'], ['TPM', 'Only once'],
  ]);
  console.log('Generated speech passed through WebView. Fake model and host only, no devices or retries.');
} finally {
  await service.close();
}
