export const sampleRate = 24_000;
export const minReleaseSamples = sampleRate;
export const maxSamples = 30 * sampleRate;

export function header(samples) {
  const data = new DataView(new ArrayBuffer(44));
  data.setUint32(0, 0x52494646); // RIFF
  data.setUint32(4, 36 + samples * 2, true);
  data.setUint32(8, 0x57415645); // WAVE
  data.setUint32(12, 0x666d7420); // fmt
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true); // PCM
  data.setUint16(22, 1, true);
  data.setUint32(24, sampleRate, true);
  data.setUint32(28, sampleRate * 2, true);
  data.setUint16(32, 2, true);
  data.setUint16(34, 16, true);
  data.setUint32(36, 0x64617461); // data
  data.setUint32(40, samples * 2, true);
  return data.buffer;
}

export function wave(samples) {
  return new Blob([header(samples.length), samples], { type: 'audio/wav' });
}
