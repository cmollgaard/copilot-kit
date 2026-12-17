import { record, windowStill } from './capture.mjs';
import { sampleRate, wave } from './wave.mjs';

const $ = id => document.getElementById(id);
const session = id => state.sessions.find(item => item.id === id);
const desktop = location.hash === '#overlay' ? window.chrome?.webview : undefined;
let state, busy, press, audio, image;
let armed = false, recording = false, hideTimer;
let unavailable = false;

async function request(action, input = {}) {
  const response = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, revision: state?.revision, ...input }),
  });
  return response.json();
}

function notify(message, error = false) {
  $('notice').hidden = !message;
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}

function lost() {
  unavailable = true;
  $('fatal').hidden = false;
  $('fatal').textContent = 'Companion unavailable. Copy any draft and check the chat before restarting.';
  if (state) {
    notify($('fatal').textContent, true);
    lock();
  }
}

async function act(action, input) {
  if (busy || press || recording || unavailable) return;
  clearTimeout(hideTimer);
  busy = true;
  if (state) lock();
  notify(({ connect: 'Reading session summaries...', confirm: 'Waiting for confirmation...',
    voice: 'Interpreting with Astra...', publish: 'Starting the local session...' })[action]);
  try {
    const result = await request(action, input);
    if (action === 'stop' && result.stopped !== undefined) {
      document.querySelector('main').remove();
      document.querySelector('footer').remove();
      $('mode').textContent = result.stopped ? 'Companion stopped' : 'Shutdown incomplete';
      $('mode').className = result.stopped ? 'badge' : 'badge error';
      $('fatal').hidden = result.stopped;
      $('fatal').textContent = result.error ?? '';
      state = undefined;
      if (result.stopped) desktop?.postMessage('quit');
      return;
    }
    state = result.state;
    if (action === 'type' && $('text').value === input.text && (!result.error || state.preview)) $('text').value = '';
    if (action === 'cancel') $('text').value = '';
    render();
    notify(state.preview?.error ? '' : result.error || state.notice, Boolean(result.error));
    if (desktop && !result.error && !state.preview && !state.choices) {
      if (action === 'cancel') hideOverlay();
      else if (action === 'confirm' || (action === 'voice' && !state.notice.startsWith('Choose'))) {
        hideTimer = setTimeout(hideOverlay, 2400);
      }
    }
  } catch {
    lost();
  } finally {
    busy = false;
    if (state) lock();
  }
}

function itemButton(item, index) {
  const button = document.createElement('button');
  button.className = 'session';
  const icon = document.createElement('span');
  icon.className = 'initial';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = index ?? item.title.split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
  const label = document.createElement('span');
  const title = document.createElement('b');
  const detail = document.createElement('small');
  title.textContent = item.title;
  detail.textContent = item.detail;
  label.append(title, detail);
  button.append(icon, label);
  if (index) {
    button.setAttribute('aria-label', `Choose ${index}: ${item.title}, ${item.detail}`);
    button.onclick = () => act('type', { text: String(index) });
  } else {
    button.setAttribute('aria-current', String(item.id === state.current));
    button.onclick = () => act('switch', { id: item.id });
  }
  return button;
}

function render() {
  document.querySelector('main').hidden = false;
  const { sessions, current, tpm, choices, preview, canRecord, connected, disconnected } = state;
  $('mode').className = `badge ${disconnected ? 'error' : connected ? 'live' : canRecord ? 'voice' : ''}`;
  $('mode').textContent = disconnected ? 'Host disconnected' : connected ? 'Live sessions'
    : canRecord ? 'Live voice / No delivery' : 'Offline trial / No delivery';
  $('recipient').textContent = session(current)?.title ?? 'Choose a recipient';
  $('detail').textContent = session(current)?.detail ?? 'Set a TPM or switch to a session.';
  $('back').hidden = !tpm || current === tpm;
  $('source').textContent = disconnected ? 'List out of date. Refresh to reconnect.'
    : connected ? 'Published by your AHP hosts' : 'Example sessions';
  $('count').textContent = sessions.length;
  $('connect').hidden = !state.canConnect;
  $('connect').textContent = connected ? 'Refresh sessions' : state.localEditors ? 'Load VS Code sessions' : 'Load AHP sessions';
  $('sessions').replaceChildren(...sessions.map(item => itemButton(item)));
  $('tpm').replaceChildren(...sessions.map(item => new Option(`${item.title} / ${item.detail}`, item.id)));
  if (!tpm) $('tpm').prepend(new Option('Choose a session', ''));
  $('tpm').value = tpm ?? '';
  $('hosting').hidden = !state.canPublish;
  $('publish').textContent = state.published ? 'Published locally' : 'Publish locally';
  $('foot').textContent = !canRecord ? 'Mic off. Run start.cmd --live for voice.'
    : connected ? 'Only approved text goes to a chat.' : 'Astra can interpret clips. Example sessions cannot receive messages.';
  $('review').hidden = !preview;
  $('compose').hidden = Boolean(preview);
  $('message').textContent = preview?.text ?? '';
  $('pendingText').textContent = state.pendingText ?? '';
  if (preview) {
    const target = session(preview.recipient);
    $('reviewHeading').textContent = preview.once ? 'One-time message to' : 'Message to';
    $('destination').textContent = target.title;
    $('destinationDetail').textContent = target.detail;
    $('chat').textContent = preview.chat ? `Chat: ${preview.chat}` : '';
    $('delivery').classList.toggle('error', Boolean(preview.error) || disconnected);
    const followUp = preview.waiting ? 'Waiting for input. This queues a separate turn and does not answer the request.'
      : 'Queue a separate turn after existing work. It may start immediately if the chat becomes idle.';
    $('delivery').textContent = preview.error ?? (disconnected ? 'Host disconnected. Copy your draft before discarding.'
      : !connected ? 'Simulation only. No message will leave the companion.'
      : `${preview.queued ? followUp : 'Start a turn, or queue it if the chat becomes busy.'} Preview expires in two minutes.`);
    $('discard').textContent = preview.id ? 'Discard' : 'Dismiss draft';
    $('confirm').hidden = !preview.id || disconnected;
    $('confirm').classList.toggle('live', connected);
    $('confirm').textContent = !connected ? 'Simulate delivery' : preview.queued ? 'Confirm queue' : 'Confirm send';
    return;
  }
  $('clarify').hidden = !choices;
  $('choices').replaceChildren(...(choices ?? []).map((id, i) => itemButton(session(id), i + 1)));
  $('prompt').textContent = choices ? 'Type a number or name' : canRecord ? 'Or type a command' : 'Type a command';
  $('text').placeholder = choices ? '1' : connected ? 'Tell TPM: review the plan' : 'Tell Design: review the new layout';
  $('preview').textContent = choices ? 'Choose' : 'Preview';
  $('hint').textContent = choices ? (canRecord ? 'Say the number in your next clip or type it here.' : 'Use a number for identical names.')
    : connected ? 'Tell X: message / Switch to X / Back to TPM' : 'Enter to preview. Shift+Enter for a new line.';
  $('command').classList.toggle('live', canRecord);
  $('examples').hidden = Boolean(choices || connected || audio);
  $('microphone').hidden = !canRecord || Boolean(audio) || Boolean(desktop);
  $('shortcut').hidden = !desktop || Boolean(audio);
  $('clip').hidden = !audio;
  $('command').hidden = Boolean(audio);
}

function lock() {
  const blocked = busy || unavailable || Boolean(press) || recording;
  const navigating = Boolean(state.choices || state.preview || audio);
  for (const button of document.querySelectorAll('button, textarea, select, input')) {
    if (!press || button !== hold) button.disabled = blocked;
  }
  for (const button of document.querySelectorAll('#sessions button, #tpm, #back, #connect, #publish, #stop')) {
    button.disabled = blocked || navigating;
  }
  $('publish').disabled ||= state.published;
  $('cancel').disabled ||= Boolean(audio);
  for (const button of document.querySelectorAll('#choices button')) button.disabled ||= Boolean(audio);
  $('preview').disabled ||= !$('text').value.trim();
  if (desktop) {
    $('hide').disabled ||= navigating;
    $('arm').textContent = armed ? 'Disable mic' : 'Enable mic';
    $('micState').textContent = recording ? 'Recording' : armed ? 'Mic off' : 'Microphone disabled';
    $('shortcut').classList.toggle('recording', recording);
    $('shortcutHint').textContent = recording ? 'Release any shortcut key to review. Limit 30 seconds.'
      : armed ? 'Hold Ctrl+Alt+Space to talk from any app.'
      : 'Enable recording only while you hold Ctrl+Alt+Space. Nothing uploads on release.';
    desktop.postMessage(blocked || audio || state.preview || state.disconnected ? 'block' : 'allow');
  }
}

$('command').onsubmit = event => {
  event.preventDefault();
  if ($('text').value.trim()) act('type', { text: $('text').value });
};
$('text').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat) $('command').requestSubmit();
  }
};
$('text').oninput = lock;
$('confirm').onclick = () => act('confirm', { id: state.preview.id });
$('discard').onclick = $('cancel').onclick = () => act('cancel');
$('tpm').onchange = event => act('tpm', { id: event.target.value });
$('back').onclick = () => act('type', { text: 'Back to TPM' });
$('connect').onclick = () => act('connect');
$('publish').onclick = () => act('publish');
$('stop').onclick = () => act('stop');
for (const button of document.querySelectorAll('#examples button')) {
  button.onclick = () => act('type', { text: button.firstElementChild.textContent });
}

function consent() {
  $('namesLabel').textContent = `Include ${(state.choices ?? state.sessions).length} session names for matching`;
  $('still').hidden = !image;
  if (image) $('still').src = image;
  else $('still').removeAttribute('src');
  $('snapshot').textContent = image ? 'Remove window still' : 'Add a window still';
  const parts = ['this recording'];
  if (image) parts.push('the window still');
  if ($('names').checked) parts.push('the listed names');
  $('consent').textContent = `Send ${parts.join(' and ')} to Copilot for interpretation. Model usage may cost credits. You review the text before delivery.`;
}

async function begin() {
  if (desktop || !state.canRecord || busy || press || audio || state.preview || unavailable) return;
  press = { controller: new AbortController() };
  lock();
  notify('');
  $('holdLabel').textContent = 'Opening mic...';
  try {
    const clip = await record(press.controller.signal, () => {
      $('hold').setAttribute('aria-pressed', 'true');
      $('holdLabel').textContent = 'Recording / release to review';
      $('micHint').textContent = 'Escape to discard. Nothing is uploaded while recording.';
    });
    if (press.cancelled) return;
    if (!clip) return notify('Hold until recording starts, then speak and release.');
    reviewClip(clip);
  } catch {
    notify('Microphone unavailable. Check browser permissions and the Windows input device.', true);
  } finally {
    press = undefined;
    $('hold').setAttribute('aria-pressed', 'false');
    $('holdLabel').textContent = 'Hold to talk';
    $('micHint').textContent = 'Mic off. Hold the button or focus it and hold Space. Limit 30 seconds.';
    lock();
  }
}

function reviewClip(clip) {
  audio = clip;
  $('playback').src = URL.createObjectURL(clip);
  consent();
  render();
}

function end(cancelled = false) {
  if (!press || press.controller.signal.aborted) return;
  press.cancelled = cancelled;
  press.controller.abort();
}

const hold = $('hold');
hold.onpointerdown = event => {
  if (event.button !== 0 || !event.isPrimary) return;
  hold.setPointerCapture(event.pointerId);
  begin();
};
hold.onpointerup = () => end();
hold.onpointercancel = hold.onlostpointercapture = hold.onblur = () => end(true);
hold.oncontextmenu = event => event.preventDefault();
hold.onkeydown = event => {
  if (event.code === 'Space' || event.code === 'Enter') {
    event.preventDefault();
    if (!event.repeat) begin();
  }
};
hold.onkeyup = event => {
  if (event.code === 'Space' || event.code === 'Enter') end();
};
window.addEventListener('keydown', event => { if (event.key === 'Escape') end(true); });
window.addEventListener('blur', () => end(true));
window.addEventListener('pagehide', () => end(true));
document.addEventListener('visibilitychange', () => { if (document.hidden) end(true); });

$('names').onchange = consent;
$('snapshot').onclick = async () => {
  busy = true;
  lock();
  notify('');
  try {
    if (image) image = undefined;
    else {
      image = await windowStill();
      if (!image) notify('Choose one window. Screens and tabs are not accepted.', true);
    }
    consent();
  } catch {
    notify('No still added. Select one window in Edge or Chrome to share a frame.', true);
  } finally {
    busy = false;
    lock();
  }
};

function dropClip() {
  $('playback').pause();
  URL.revokeObjectURL($('playback').src);
  $('playback').removeAttribute('src');
  $('playback').load();
  audio = image = undefined;
  $('names').checked = false;
  consent();
  render();
  lock();
}
$('drop').onclick = () => {
  dropClip();
  if (desktop && !state.choices) hideOverlay();
};
$('interpret').onclick = async () => {
  busy = true;
  lock();
  try {
    const data = new Uint8Array(await audio.arrayBuffer()).toBase64();
    const payload = { audio: data, image: image?.split(',')[1], includeNames: $('names').checked };
    dropClip();
    busy = false;
    await act('voice', payload);
  } catch {
    busy = false;
    lock();
    notify('Could not prepare this recording. Use a current Edge or Chrome browser.', true);
  }
};

function layout(compact) {
  document.documentElement.classList.toggle('compact', compact);
  $('viewMode').textContent = compact ? 'Sessions & typing' : 'Compact view';
  const height = compact ? Math.ceil(document.body.getBoundingClientRect().height) : 0;
  desktop.postMessage(`height:${height}`);
}

function hideOverlay() {
  clearTimeout(hideTimer);
  desktop.postMessage('hide');
  layout(true);
}

function onDesktopMessage({ data }) {
  clearTimeout(hideTimer);
  if (data === 'expand') return layout(false);
  if (data === 'armed' || data === 'disarmed') {
    armed = data === 'armed';
    if (armed && document.documentElement.classList.contains('compact')) hideOverlay();
  } else if (data === 'recording') {
    recording = true;
    notify('');
  } else if (data === 'cancelled' || data === 'device-error') {
    recording = false;
    notify(data === 'cancelled' ? 'Recording discarded.' : 'Microphone unavailable. Check Windows microphone access and your default input.', true);
  } else if (data.startsWith('pcm:')) {
    recording = false;
    const samples = new Int16Array(Uint8Array.fromBase64(data.slice(4)).buffer);
    if (samples.length >= sampleRate / 5) reviewClip(wave(samples));
    else notify('Hold until recording starts, then speak and release.');
  }
  lock();
}

if (desktop) {
  document.documentElement.classList.add('desktop', 'compact');
  $('viewMode').hidden = $('hide').hidden = false;
  $('clipHeading').textContent = 'Review clip / Mic off';
  $('stop').textContent = 'Quit';
  $('arm').onclick = () => desktop.postMessage(armed ? 'disarm' : 'arm');
  $('viewMode').onclick = () => {
    clearTimeout(hideTimer);
    layout(!document.documentElement.classList.contains('compact'));
  };
  $('hide').onclick = hideOverlay;
  desktop.addEventListener('message', onDesktopMessage);
  new ResizeObserver(() => layout(document.documentElement.classList.contains('compact'))).observe(document.body);
}

await act('state');
if (desktop && state) desktop.postMessage('ready');
setInterval(async () => {
  if (busy || press || recording || unavailable || !(state?.connected || state?.published)) return;
  const previous = state;
  try {
    const health = await request('health');
    if (state !== previous || busy || press || recording) return;
    if ((state.connected && health.disconnected !== state.disconnected) || health.published !== state.published) {
      if (state.published && !health.published) notify('The local listener stopped. Restart the companion before publishing again.', true);
      state.disconnected = state.connected && health.disconnected;
      state.published = health.published;
      render();
      lock();
    }
  } catch {
    lost();
  }
}, 4000);
