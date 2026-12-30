import { record, windowStill } from './capture.mjs';
import { minReleaseSamples, wave } from './wave.mjs';

const $ = id => document.getElementById(id);
const session = id => state.sessions.find(item => item.id === id);
const needsHost = () => state.canConnect && (!state.connected || !state.sessions.length || (state.disconnected && !state.canWait));
const waiting = {
  connect: 'Reading session summaries...', confirm: 'Waiting for host confirmation...',
  voice: 'Interpreting with Astra...', release: 'Interpreting with Astra...',
  prepare: 'Checking the recipient...', review: 'Checking the destination chat...', publish: 'Starting the local session...',
};
const desktop = location.hash === '#overlay' ? window.chrome?.webview : undefined;
let authorization;
let state, busy, press, audio, image, uncertainApproval;
let armed = false, arming = false, recording = false, windowHold = false, hideTimer;
let unavailable = false;

function post(path, access, body, timeout) {
  return fetch(path, {
    method: 'POST', credentials: 'omit', redirect: 'error',
    headers: { 'Content-Type': 'application/json', ...(access && { Authorization: access }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
}

async function request(action, input = {}) {
  const timeout = ['voice', 'release'].includes(action) ? 90_000 : ['state', 'health'].includes(action) ? 5_000 : 45_000;
  const response = await post('/api', authorization, { action, revision: state?.revision, ...input }, timeout);
  return response.json();
}

function notify(message, error = false) {
  $('notice').hidden = !message;
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}

function lost(message = 'Companion unavailable. Check status and the destination before sending again.') {
  unavailable = true;
  notify('');
  $('fatal').hidden = $('recover').hidden = false;
  $('fatal').textContent = message;
  if (state) lock();
}

async function act(action, input) {
  if (busy || press || recording || (unavailable && action !== 'state')) return;
  clearTimeout(hideTimer);
  const recovering = unavailable;
  let approving = action === 'confirm' ? input.id : undefined;
  busy = true;
  $('recover').disabled = true;
  if (state) lock();
  notify(action === 'type' && state?.connected ? waiting.review : waiting[action]);
  const reminder = ['voice', 'release'].includes(action) && setTimeout(() => {
    notify('Still waiting for interpretation or a chat check. Nothing sent to a chat yet.');
  }, 8_000);
  try {
    let result = await request(action, input);
    clearTimeout(reminder);
    // Only a fresh native release may advance this exact preview. Never advance a recovered state.
    if (desktop && armed && action === 'release' && !result.error && result.state.preview?.onRelease &&
        result.state.preview.id && result.state.connected && (!result.state.disconnected || result.state.preview.offline) &&
        result.state.current === state.current && result.state.revision === state.revision + 1) {
      state = result.state;
      approving = state.preview.id;
      notify(state.disconnected ? 'Saving approved text locally...' : `Waiting for host confirmation: ${session(state.preview.recipient).title}...`);
      result = await request('confirm', { id: approving });
    }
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
    const { activity } = result.state;
    if (activity?.status === 'waiting') {
      lost(`${waiting[activity.step] ?? 'Still working...'} Check again without repeating the request.`);
      return;
    }
    unavailable = false;
    $('fatal').hidden = $('recover').hidden = true;
    const unchanged = recovering && state?.revision === result.state.revision;
    if (desktop && !state) $('windowShortcut').checked = result.state.windowShortcut === true;
    state = result.state;
    renderOutbox(result.outbox);
    if (action === 'type' && $('text').value === input.text && (!result.error || state.preview)) $('text').value = '';
    if (action === 'cancel') $('text').value = '';
    if (audio && (action === 'connect' || recovering)) $('names').checked = false;
    if (audio && !result.error && (action === 'voice' || action === 'confirm')) clearClip();
    render();
    const error = result.error || (recovering && activity?.status === 'failed' && 'The last request failed. Check the destination.');
    const notice = action === 'cancelDelivery' ? 'Removed from Outbox.' : unchanged ? 'Status checked. No request was repeated.' : state.notice;
    notify(state.preview?.error && action !== 'cancelDelivery' ? '' : error || notice, Boolean(error));
    if (desktop && action === 'prepare') return !result.error && !needsHost() && Boolean(state.current);
    if (desktop && !state.preview && !state.choices && !audio) {
      if (!result.error && action === 'cancel') hideOverlay();
      else if (action === 'release' && !result.error && state.notice.startsWith('Choose')) layout(false);
      else if ((!result.error && action === 'confirm') || action === 'release') {
        hideTimer = setTimeout(hideOverlay, result.error ? 4500 : 2400);
      }
    }
  } catch {
    if (approving) {
      uncertainApproval = approving;
      render();
    }
    lost();
  } finally {
    clearTimeout(reminder);
    busy = false;
    $('recover').disabled = false;
    if (state) lock();
  }
}

let outboxVersion;
function renderOutbox(outbox) {
  const version = JSON.stringify(outbox);
  if (!outbox || version === outboxVersion) return;
  outboxVersion = version;
  const { items = [], notice } = outbox;
  const labels = {
    waiting: 'Waiting locally', checking: 'Checking original chat', sending: 'Checking host confirmation', started: 'Host accepted',
    queued: 'Host queued', review: 'Needs review. No automatic send.', uncertain: 'Unconfirmed. Check the chat.',
  };
  const pending = items.filter(item => !['started', 'queued'].includes(item.state));
  $('outbox').hidden = false;
  $('outboxTitle').textContent = pending.length ? `Outbox (${pending.length} pending)` : 'Outbox';
  $('outboxNotice').textContent = notice || (!items.length ? 'No deliveries.' : '');
  $('deliveries').replaceChildren(...items.map(({ id, code, state, blocked }) => {
    const row = document.createElement('section');
    const label = document.createElement('b');
    label.textContent = blocked ? 'Waiting locally behind an earlier message' : labels[state];
    if (['uncertain', 'review'].includes(state)) label.className = 'error';
    const detail = document.createElement('p');
    detail.textContent = `Session ${code} / Message ${id.slice(0, 8)}`;
    row.append(label, detail);
    if (!['waiting', 'checking', 'review', 'uncertain'].includes(state)) return row;
    const text = document.createElement('p');
    text.className = 'payload';
    text.hidden = true;
    const show = document.createElement('button');
    show.className = 'quiet';
    show.textContent = 'Show text';
    show.onclick = async () => {
      try {
        if (text.hidden) {
          const result = await request('outboxText', { id });
          if (result.error) return notify(result.error, true);
          text.textContent = result.text;
        } else text.textContent = '';
        text.hidden = !text.hidden;
        show.textContent = text.hidden ? 'Show text' : 'Hide text';
      } catch {
        notify('Cannot read the outbox. Check status before trying again.', true);
      }
    };
    const cancel = document.createElement('button');
    cancel.className = 'quiet';
    cancel.textContent = state === 'uncertain' ? 'Dismiss after checking' : 'Cancel delivery';
    cancel.onclick = () => act('cancelDelivery', { id, state });
    row.append(text, show, cancel);
    return row;
  }));
}

function itemButton(item, index) {
  const button = document.createElement('button');
  button.className = 'session';
  const icon = document.createElement('span');
  icon.className = 'initial';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = index ?? item.title.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase();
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
  const { sessions, current, tpm, choices, preview, canRecord, canConnect, connected, disconnected } = state;
  const unloaded = canConnect && !connected;
  $('mode').className = `badge ${disconnected ? 'error' : connected ? 'live' : canRecord ? 'voice' : ''}`;
  $('mode').textContent = disconnected ? (state.canWait ? 'Host offline / Outbox' : 'Host disconnected') : connected ? 'Live sessions'
    : unloaded ? 'Not connected' : 'Offline trial / No delivery';
  $('recipient').textContent = needsHost() ? 'No live recipient' : session(current)?.title ?? 'Choose a recipient';
  $('detail').textContent = unloaded ? 'Load live sessions to choose a recipient.'
    : needsHost() ? 'Refresh sessions to find an available chat.'
    : session(current)?.detail ?? 'Set a TPM or switch to a session.';
  $('back').hidden = !tpm || current === tpm;
  $('source').textContent = disconnected ? 'List out of date. Refresh to reconnect.'
    : canConnect ? state.sourceLabel : 'Example sessions';
  $('count').textContent = sessions.length;
  $('connect').hidden = !canConnect;
  $('connect').className = needsHost() || disconnected ? 'primary' : 'quiet';
  $('connect').textContent = connected ? 'Refresh sessions' : state.loadLabel;
  $('sessions').replaceChildren(...sessions.map(item => itemButton(item)));
  $('tpm').replaceChildren(...sessions.map(item => new Option(`${item.title} / ${item.detail}`, item.id)));
  if (!tpm) $('tpm').prepend(new Option('Choose a session', ''));
  $('tpm').value = tpm ?? '';
  $('hosting').hidden = !state.canPublish;
  $('publish').textContent = state.published ? 'Published locally' : 'Publish locally';
  $('foot').textContent = desktop ? 'Shortcut: release to send. Typing: review first.'
    : !canRecord ? (canConnect ? 'Typing only. Review before sending.' : 'Mic off. Run start.cmd --live for voice.')
    : 'Only approved text goes to a chat.';
  $('review').hidden = !preview;
  $('compose').hidden = Boolean(preview);
  $('clip').hidden = !audio;
  $('message').textContent = preview?.text ?? '';
  $('pendingText').textContent = state.pendingText ?? '';
  if (preview) {
    const target = session(preview.recipient);
    $('reviewHeading').textContent = preview.once ? 'One-time message to' : 'Message to';
    $('destination').textContent = target.title;
    $('destinationDetail').textContent = target.detail;
    $('chat').textContent = preview.chat ? `Chat: ${preview.chat}` : '';
    const uncertain = Boolean(preview.id) && preview.id === uncertainApproval;
    $('delivery').classList.toggle('error', Boolean(preview.error) || disconnected || uncertain);
    const followUp = preview.waiting ? 'Waiting for input. This queues a separate turn and does not answer the request.'
      : 'Queue a separate turn after existing work. It may start immediately if the chat becomes idle.';
    const offline = preview.offline === 'waiting' ? 'Keep on this PC until the verified chat returns or you cancel.'
      : 'Save for review only. The returning host cannot prove its identity.';
    $('delivery').textContent = preview.error ?? (uncertain ? 'Delivery unconfirmed. Check the chat before trying again.'
      : disconnected ? preview.offline ? offline : 'Host disconnected. Copy your draft before discarding.'
      : !connected ? 'Simulation only. No message will leave the companion.'
      : `${preview.queued ? followUp : 'Start a turn, or queue it if the chat becomes busy.'} Preview expires in two minutes.` +
        (preview.offline ? ` If offline: ${offline}` : ''));
    $('discard').textContent = preview.id && !uncertain ? 'Discard' : 'Dismiss draft';
    $('confirm').hidden = !preview.id || (disconnected && !preview.offline) || uncertain;
    $('confirm').classList.toggle('live', connected);
    $('confirm').textContent = !connected ? 'Simulate delivery' : disconnected
      ? (preview.offline === 'waiting' ? 'Confirm local delivery' : 'Save for review') : preview.queued ? 'Confirm queue' : 'Confirm send';
    return;
  }
  $('clarify').hidden = !choices;
  $('choices').replaceChildren(...(choices ?? []).map((id, i) => itemButton(session(id), i + 1)));
  $('prompt').textContent = choices ? 'Type a number or name' : canRecord ? 'Or type a command' : 'Type a command';
  $('text').placeholder = choices ? '1' : canConnect ? 'Tell TPM: review the plan' : 'Tell Design: review the new layout';
  $('preview').textContent = choices ? 'Choose' : 'Preview';
  $('hint').textContent = choices ? (canRecord ? 'Say the number in your next clip or type it here.' : 'Use a number for identical names.')
    : canConnect ? 'Tell X: message / Switch to X / Back to TPM' : 'Enter to preview. Shift+Enter for a new line.';
  $('command').classList.toggle('live', canRecord);
  $('examples').hidden = Boolean(choices || canConnect || audio);
  $('microphone').hidden = !canRecord || Boolean(audio) || Boolean(desktop);
  $('shortcut').hidden = !desktop || Boolean(audio);
  $('command').hidden = Boolean(audio);
  if (audio) consent();
}

function lock() {
  const blocked = busy || arming || unavailable || Boolean(press) || recording;
  const deciding = Boolean(state.choices || state.preview);
  const navigating = deciding || Boolean(audio);
  for (const button of document.querySelectorAll('button, textarea, select, input')) {
    if (!press || button !== hold) button.disabled = blocked;
  }
  for (const button of document.querySelectorAll('#sessions button, #tpm, #back')) {
    button.disabled = blocked || deciding || needsHost() || state.disconnected;
  }
  $('connect').disabled = blocked || deciding;
  $('stop').disabled = blocked || navigating;
  $('publish').disabled = blocked || navigating || state.published;
  $('recover').disabled = busy;
  $('drop').disabled = busy;
  $('interpret').disabled ||= needsHost();
  $('cancel').disabled ||= Boolean(audio) && !state.disconnected;
  for (const button of document.querySelectorAll('#choices button')) button.disabled ||= Boolean(audio);
  $('text').disabled ||= needsHost();
  $('preview').disabled ||= needsHost() || !$('text').value.trim();
  if (desktop) {
    const shortcut = $('f8').checked ? 'F8 or AltGr+Space' : 'AltGr+Space (Ctrl+Alt+Space)';
    const inactive = needsHost() || !state.current;
    $('hide').disabled = recording || busy;
    $('arm').disabled ||= !armed && (inactive || deciding);
    $('arm').textContent = armed ? 'Disable mic' : 'Enable mic + auto-send';
    $('arm').className = armed ? 'quiet' : 'primary';
    $('singleKey').hidden = $('windowKey').hidden = armed;
    $('micState').textContent = recording ? 'Recording' : armed ? 'Mic off / auto-send on' : 'Microphone off';
    $('shortcut').classList.toggle('recording', recording);
    $('shortcutHint').textContent = recording ? 'Release to send. Say "discard" last to cancel. At 30 seconds the recording is cancelled.'
      : armed && state.choices ? `Hold ${shortcut} and say a number or "discard".`
      : armed ? `Hold ${shortcut} for audio.${state.windowShortcut ? ' AltGr+comma adds the active window.' : ''} Release to send, or say "discard" last.`
      : 'AltGr+Space (Ctrl+Alt+Space) and F8 send audio only to Astra, including "discard". Clear messages go without review. Offline text stays on this PC until delivered or cancelled. This can use credits.';
    desktop.postMessage(!armed || blocked || audio || state.preview || inactive ? 'block' : 'allow');
    if (armed && inactive) desktop.postMessage('disarm');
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
$('connect').onclick = () => {
  if (armed) desktop.postMessage('disarm');
  act('connect');
};
$('recover').onclick = () => act('state');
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

function clearClip() {
  $('playback').pause();
  URL.revokeObjectURL($('playback').src);
  $('playback').removeAttribute('src');
  $('playback').load();
  audio = image = undefined;
  $('names').checked = false;
  consent();
}
$('drop').onclick = () => {
  clearClip();
  render();
  lock();
  if (desktop && !state.choices) hideOverlay();
};
$('interpret').onclick = async () => {
  busy = true;
  lock();
  try {
    $('playback').pause();
    const data = new Uint8Array(await audio.arrayBuffer()).toBase64();
    const payload = { audio: data, image: image?.split(',')[1], includeNames: $('names').checked };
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
  attachment('');
  $('playback').pause();
  desktop.postMessage('hide');
  layout(true);
}

function attachment(text) {
  $('attachment').textContent = text;
  $('attachment').hidden = !text;
}

async function onDesktopMessage({ data }) {
  clearTimeout(hideTimer);
  if (data === 'expand') return layout(false);
  if (data.startsWith('armed')) {
    // Save only successfully registered shortcuts. Keep capture blocked until
    // the recipient check returns, and never undo a lock or disarm during it.
    if (!arming) return desktop.postMessage('disarm');
    const ready = await act('prepare', { windowShortcut: data.includes('-window') });
    armed = arming && ready === true;
    arming = false;
    attachment('');
    if (armed) {
      $('f8').checked = data.includes('-f8');
      hideOverlay();
    } else desktop.postMessage('disarm');
  } else if (data === 'disarmed') {
    armed = arming = false;
    attachment('');
  } else if (data === 'f8-error') {
    arming = false;
    $('f8').checked = false;
    notify('F8 is in use. Mic still off. Enable again without F8.', true);
  } else if (data === 'window-error') {
    arming = false;
    $('windowShortcut').checked = false;
    notify('AltGr+comma is in use. Mic still off. Enable again for audio only.', true);
  } else if (data === 'recording' || data === 'recording-window') {
    recording = true;
    windowHold = data === 'recording-window';
    attachment(windowHold ? 'Checking active window...' : 'Audio only');
    notify('');
  } else if (data === 'window-ready' || data === 'window-unavailable') {
    if (recording && windowHold) attachment(data === 'window-ready' ? 'Window still attached' : 'Window unavailable. Audio only.');
    return;
  } else if (data === 'short') {
    recording = false;
    hideOverlay();
  } else if (data.startsWith('pcm:')) {
    if (!recording) return;
    recording = false;
    if (!armed || busy || unavailable || needsHost()) {
      notify('Recording cancelled. Nothing sent.', true);
    } else {
      busy = true;
      lock();
      let encoded;
      try {
        const [pcm, still] = data.slice(4).split(':');
        const samples = new Int16Array(Uint8Array.fromBase64(pcm).buffer);
        if (samples.length < minReleaseSamples) hideOverlay();
        else if (samples.some(value => value !== 0)) {
          encoded = { audio: new Uint8Array(await wave(samples).arrayBuffer()).toBase64() };
          if (windowHold && state.windowShortcut && still) {
            encoded.windowHold = true;
            encoded.image = still;
          }
          if (windowHold) attachment(encoded.image ? 'Window still attached' : 'Window unavailable. Audio only.');
        } else notify('Silent recording. Nothing sent.');
      } catch {
        notify('Could not prepare the recording. Nothing sent.', true);
      } finally {
        busy = false;
      }
      if (encoded && armed) return act('release', encoded);
    }
  } else {
    recording = false;
    attachment('');
    const reasons = {
      limit: '30-second limit reached. Recording discarded. Nothing sent.',
      cancelled: 'Recording discarded. Nothing sent.',
      'device-error': 'Microphone unavailable. Check Windows microphone access and your default input.',
    };
    notify(reasons[data] ?? 'Recording stopped. Nothing sent.', true);
    if (data === 'limit' && !state.choices) hideTimer = setTimeout(hideOverlay, 2400);
  }
  lock();
}

if (desktop) {
  document.documentElement.classList.add('desktop', 'compact');
  $('viewMode').hidden = $('hide').hidden = false;
  $('stop').textContent = 'Quit';
  $('arm').onclick = () => {
    if (armed) return desktop.postMessage('disarm');
    arming = true;
    lock();
    desktop.postMessage('arm' + ($('f8').checked ? '-f8' : '') + ($('windowShortcut').checked ? '-window' : ''));
  };
  $('viewMode').onclick = () => {
    clearTimeout(hideTimer);
    layout(!document.documentElement.classList.contains('compact'));
  };
  $('hide').onclick = hideOverlay;
  desktop.addEventListener('message', onDesktopMessage);
  new ResizeObserver(() => layout(document.documentElement.classList.contains('compact'))).observe(document.body);
}

async function openBrowser() {
  const ticket = location.hash.slice(1);
  history.replaceState(null, '', '/');
  if (!ticket) return;
  const response = await post('/open', `Bearer ${ticket}`, {}, 5000);
  if (response.ok) return response.text();
  if (response.status !== 403) throw new Error('Browser launch failed.');
}

if (!desktop) {
  let error = 'Press Enter in the companion launcher to open a fresh window.';
  try {
    authorization = await openBrowser();
  } catch {
    error = 'Cannot reach the companion. Check that the launcher is running, then press Enter there to reopen.';
  }
  if (!authorization) {
    $('fatal').hidden = false;
    $('fatal').textContent = error;
    $('recover').hidden = $('stop').hidden = true;
  }
}
if (desktop || authorization) await act('state');
if (desktop && state) desktop.postMessage('ready');
setInterval(async () => {
  if (busy || press || recording || unavailable || !(state?.connected || state?.published || (state && outboxVersion))) return;
  const previous = state;
  try {
    const health = await request('health');
    if (state !== previous || busy || press || recording) return;
    renderOutbox(health.outbox);
    if ((state.connected && health.disconnected !== state.disconnected) || health.published !== state.published) {
      if (state.published && !health.published) notify('The local listener stopped. Restart the companion before publishing again.', true);
      state.disconnected = state.connected && health.disconnected;
      state.published = health.published;
      render();
      lock();
    }
  } catch {
    if (state === previous && !busy && !press && !recording) lost();
  }
}, 4000);
