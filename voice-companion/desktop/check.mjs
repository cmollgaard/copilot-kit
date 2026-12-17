import assert from 'node:assert/strict';
import { Companion } from '../companion.mjs';
import { serve } from '../server.mjs';
import { header, sampleRate } from '../web/wave.mjs';
import { runDesktop } from './launch.mjs';

let interpretations = 0;
const service = await serve(new Companion({
  voice: {
    async interpret({ audio, image, includeNames }) {
      const clip = Buffer.from(audio, 'base64');
      assert.deepEqual(clip.subarray(0, 44), Buffer.from(header(sampleRate / 2)));
      assert.deepEqual(clip.subarray(44), Buffer.alloc(sampleRate));
      assert.equal(image, undefined);
      assert.equal(includeNames, false);
      interpretations++;
      return { kind: 'tell', target: 'Design', text: 'Synthetic desktop trial' };
    },
    async close() {},
  },
}));
try {
  await runDesktop(service.origin, true);
  assert.equal(interpretations, 1);
  console.log('Desktop fixture passed: no devices, real sessions or model requests.');
} finally {
  await service.close();
}
