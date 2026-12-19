import test from 'node:test';
import assert from 'node:assert/strict';
import { record, windowStill } from '../web/capture.mjs';
import { maxSamples } from '../web/wave.mjs';

test('the audio worklet clips to mono PCM16, flushes on release and stops at the cap', async () => {
  let Processor;
  globalThis.AudioWorkletProcessor = class { port = {}; };
  globalThis.registerProcessor = (_, implementation) => { Processor = implementation; };
  await import('../web/recorder.mjs');
  const worklet = new Processor();
  let data;
  worklet.port.postMessage = samples => { data = samples; };
  worklet.process([[new Float32Array([-2, -0.5, 0, 0.5, 2])]]);
  assert.equal(data, undefined);
  worklet.port.onmessage();
  assert.deepEqual([...data], [-32768, -16384, 0, 16384, 32767]);
  const long = new Processor();
  long.port.postMessage = worklet.port.postMessage;
  assert.equal(long.process([[new Float32Array(maxSamples + 1)]]), false);
  assert.equal(data.length, maxSamples);
});

test('a release during a permission prompt closes the late stream without starting recording', async () => {
  const controller = new AbortController();
  let stopped = false;
  globalThis.AudioContext = class {
    resume() {}
    audioWorklet = { addModule() {} };
    close() {}
  };
  navigator.mediaDevices = {
    async getUserMedia() {
      controller.abort();
      return { getTracks: () => [{ stop() { stopped = true; } }] };
    },
  };
  const clip = await record(controller.signal, () => assert.fail('Recording after release'));
  assert.equal(clip, undefined);
  assert.equal(stopped, true);
});

test('a screen, tab or unidentified source is stopped before drawing a window still', async () => {
  for (const displaySurface of ['monitor', 'browser', undefined]) {
    let stopped = false;
    globalThis.document = { createElement: () => ({}) };
    navigator.mediaDevices = {
      getDisplayMedia: async () => ({
        getVideoTracks: () => [{ getSettings: () => ({ displaySurface }) }],
        getTracks: () => [{ stop() { stopped = true; } }],
      }),
    };
    assert.equal(await windowStill(), undefined);
    assert.equal(stopped, true);
  }
});
