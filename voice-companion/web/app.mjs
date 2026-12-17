const $ = id => document.getElementById(id);
const session = id => state.sessions.find(item => item.id === id);
let state, busy;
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
  if (state) lock();
}

async function act(action, input) {
  if (busy || unavailable) return;
  busy = true;
  if (state) lock();
  notify(({ connect: 'Reading session summaries...', confirm: 'Waiting for confirmation...' })[action]);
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
    state = result.state;
    if (action === 'type' && $('text').value === input.text && (!result.error || state.preview)) $('text').value = '';
    if (action === 'cancel') $('text').value = '';
    render();
    notify(state.preview?.error ? '' : result.error || state.notice, Boolean(result.error));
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
  $('recipient').textContent = unloaded ? 'Load VS Code sessions' : session(current)?.title ?? 'Choose a recipient';
  $('detail').textContent = unloaded ? 'Connect to your local Agents window to choose a chat.'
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
  const inactive = !state.sessions.length || state.disconnected;
  for (const control of document.querySelectorAll('button, textarea, select')) control.disabled = blocked;
  for (const button of document.querySelectorAll('#sessions button, #tpm, #back')) {
    button.disabled = blocked || navigating || inactive;
  }
  $('connect').disabled = $('stop').disabled = blocked || navigating;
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
    lost();
  }
}, 4000);
