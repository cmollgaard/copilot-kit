import { maxSamples } from './wave.mjs';

class Recorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(maxSamples);
    this.position = 0;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (!this.samples) return;
    const clip = this.samples.subarray(0, this.position);
    this.port.postMessage(clip, [clip.buffer]);
    this.samples = null;
  }

  process([channels]) {
    if (!this.samples) return false;
    const mono = channels[0];
    if (!mono) return true;
    for (let i = 0; i < mono.length && this.position < maxSamples; i++) {
      this.samples[this.position++] = Math.max(-32768, Math.min(32767, Math.round(mono[i] * 32768)));
    }
    if (this.position === maxSamples) this.finish();
    return this.samples !== null;
  }
}

registerProcessor('voice-recorder', Recorder);
