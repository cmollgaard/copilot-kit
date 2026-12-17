const $ = id => document.getElementById(id);
const session = id => state.sessions.find(item => item.id === id);
const needsHost = () => state.canConnect && (!state.connected || state.disconnected || !state.sessions.length);
const waiting = {
  connect: 'Reading session summaries...', confirm: 'Waiting for host confirmation...', review: 'Checking the destination chat...',
};
let state, busy, uncertainApproval;
let unavailable = false;

async function request(action, input = {}) {
  const response = await fetch('/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, revision: state?.revision, ...input }),
    signal: AbortSignal.timeout(['state', 'health'].includes(action) ? 5_000 : 45_000),
  });
  return response.json();
}

function notify(message, error = false) {
  $('notice').hidden = !message;
  $('notice').textContent = message;
  $('notice').classList.toggle('error', error);
}

function lost(message = 'Companion unavailable. Check status before trying again. Nothing retries automatically.') {
  unavailable = true;
  notify('');
  $('fatal').hidden = $('recover').hidden = false;
  $('fatal').textContent = message;
  if (state) lock();
}

async function act(action, input) {
  if (busy || (unavailable && action !== 'state')) return;
  const recovering = unavailable;
  busy = true;
  $('recover').disabled = true;
  if (state) lock();
  notify(action === 'type' && state?.connected ? waiting.review : waiting[action]);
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
    state = result.state;
    if (action === 'type' && $('text').value === input.text && (!result.error || state.preview)) $('text').value = '';
    if (action === 'cancel') $('text').value = '';
    render();
    const error = result.error || (recovering && activity?.status === 'failed' && 'The last request failed. Nothing was retried.');
    const notice = unchanged ? 'Status checked. No request was repeated.' : state.notice;
    notify(state.preview?.error ? '' : error || notice, Boolean(error));
  } catch {
    if (action === 'confirm') uncertainApproval = input.id;
    lost();
  } finally {
    busy = false;
    $('recover').disabled = false;
    if (state) lock();
  }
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
  const { sessions, current, tpm, choices, preview, canConnect, connected, disconnected } = state;
  const unloaded = canConnect && !connected;
  $('mode').className = `badge ${disconnected ? 'error' : connected ? 'live' : ''}`;
  $('mode').textContent = disconnected ? 'Host disconnected' : connected ? 'Live sessions'
    : unloaded ? 'Not connected' : 'Offline trial / No delivery';
  $('recipient').textContent = needsHost() ? 'No live recipient' : session(current)?.title ?? 'Choose a recipient';
  $('detail').textContent = unloaded ? 'Load VS Code sessions to choose a chat.'
    : needsHost() ? 'Refresh sessions to find an available chat.'
    : session(current)?.detail ?? 'Set a TPM or switch to a session.';
  $('back').hidden = !tpm || current === tpm;
  $('source').textContent = disconnected ? 'List out of date. Refresh to reconnect.'
    : canConnect ? 'Local VS Code Agent Host' : 'Example sessions';
  $('count').textContent = sessions.length;
  $('connect').hidden = !canConnect;
  $('connect').textContent = connected ? 'Refresh sessions' : 'Load VS Code sessions';
  $('sessions').replaceChildren(...sessions.map(item => itemButton(item)));
  $('tpm').replaceChildren(...sessions.map(item => new Option(`${item.title} / ${item.detail}`, item.id)));
  if (!tpm) $('tpm').prepend(new Option('Choose a session', ''));
  $('tpm').value = tpm ?? '';
  $('foot').textContent = canConnect ? 'Only confirmed text goes to a chat.'
    : 'Examples only. Run start.cmd --live to use VS Code.';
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
    const uncertain = Boolean(preview.id) && preview.id === uncertainApproval;
    $('delivery').classList.toggle('error', Boolean(preview.error) || disconnected || uncertain);
    const followUp = preview.waiting ? 'Waiting for input. This queues a separate turn and does not answer the request.'
      : 'Queue a separate turn after existing work. It may start immediately if the chat becomes idle.';
    $('delivery').textContent = preview.error ?? (uncertain ? 'Delivery unconfirmed. Check the chat before trying again.'
      : disconnected ? 'Host disconnected. Copy your draft before discarding.'
      : !connected ? 'Simulation only. No message will leave the companion.'
      : `${preview.queued ? followUp : 'Start a turn, or queue it if the chat becomes busy.'} Preview expires in two minutes.`);
    $('discard').textContent = preview.id && !uncertain ? 'Discard' : 'Dismiss draft';
    $('confirm').hidden = !preview.id || disconnected || uncertain;
    $('confirm').classList.toggle('live', connected);
    $('confirm').textContent = !connected ? 'Simulate delivery' : preview.queued ? 'Confirm queue' : 'Confirm send';
    return;
  }
  $('clarify').hidden = !choices;
  $('choices').replaceChildren(...(choices ?? []).map((id, i) => itemButton(session(id), i + 1)));
  $('prompt').textContent = choices ? 'Type a number or name' : 'Type a command';
  $('text').placeholder = choices ? '1' : canConnect ? 'Tell TPM: review the plan' : 'Tell Design: review the new layout';
  $('preview').textContent = choices ? 'Choose' : 'Preview';
  $('hint').textContent = choices ? 'Use a number for identical names.'
    : canConnect ? 'Tell X: message / Switch to X / Back to TPM' : 'Enter to preview. Shift+Enter for a new line.';
  $('examples').hidden = Boolean(choices || canConnect);
}

function lock() {
  const blocked = busy || unavailable;
  const navigating = Boolean(state.choices || state.preview);
  const inactive = needsHost();
  for (const control of document.querySelectorAll('button, textarea, select')) control.disabled = blocked;
  for (const button of document.querySelectorAll('#sessions button, #tpm, #back')) {
    button.disabled = blocked || navigating || inactive;
  }
  $('connect').disabled = $('stop').disabled = blocked || navigating;
  $('recover').disabled = busy;
  $('text').disabled ||= inactive;
  $('preview').disabled ||= inactive || !$('text').value.trim();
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
$('recover').onclick = () => act('state');
$('stop').onclick = () => act('stop');
for (const button of document.querySelectorAll('#examples button')) {
  button.onclick = () => act('type', { text: button.firstElementChild.textContent });
}

await act('state');
setInterval(async () => {
  if (busy || unavailable || !state?.connected) return;
  const previous = state;
  try {
    const health = await request('health');
    if (state !== previous || busy) return;
    if (health.disconnected !== state.disconnected) {
      state.disconnected = health.disconnected;
      render();
      lock();
    }
  } catch {
    if (state === previous && !busy) lost();
  }
}, 4000);
