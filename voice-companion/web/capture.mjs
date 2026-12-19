import { wave, sampleRate } from './wave.mjs';

function stop(stream) {
  stream?.getTracks().forEach(track => track.stop());
}

export async function record(signal, ready) {
  const context = new AudioContext({ sampleRate });
  let stream, timer, finish;
  try {
    await context.resume();
    await context.audioWorklet.addModule('./recorder.mjs');
    if (signal.aborted) return;
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
    if (signal.aborted) return;
    const node = new AudioWorkletNode(context, 'voice-recorder');
    const clip = new Promise((resolve, reject) => {
      node.port.onmessage = event => resolve(event.data);
      node.onprocessorerror = () => reject(new Error('Audio processing failed'));
      stream.getAudioTracks()[0].onended = () => reject(new Error('Microphone disconnected'));
      finish = () => {
        stop(stream);
        node.port.postMessage('finish');
        clearTimeout(timer);
        timer = setTimeout(() => reject(new Error('No audio received')), 1500);
      };
      signal.addEventListener('abort', finish, { once: true });
      timer = setTimeout(finish, 30_000);
    });
    // The worklet emits no sound. Connecting its silent output keeps processing active.
    node.connect(context.destination);
    context.createMediaStreamSource(stream).connect(node);
    ready();
    const samples = await clip;
    if (samples.length >= sampleRate / 5) return wave(samples);
  } finally {
    stop(stream);
    clearTimeout(timer);
    if (finish) signal.removeEventListener('abort', finish);
    await context.close();
  }
}

export async function windowStill() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { displaySurface: 'window' }, audio: false,
    monitorTypeSurfaces: 'exclude', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
  });
  const video = document.createElement('video');
  let timer;
  try {
    if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'window') return;
    video.muted = true;
    video.srcObject = stream;
    await Promise.race([
      video.play(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('No frame available')), 3000); }),
    ]);
    const scale = Math.min(1, 1600 / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    clearTimeout(timer);
    stop(stream);
    video.srcObject = null;
  }
}
