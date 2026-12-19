export class UserError extends Error {}

export const examples = [
  { id: 'lead', title: 'TPM', detail: 'Programme lead' },
  { id: 'design', title: 'Design', detail: 'App team' },
  { id: 'windows', title: 'Build Windows', detail: 'Release team' },
  { id: 'web', title: 'Build Web', detail: 'Release team' },
];

const key = text => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

export function findDefault(sessions, name) {
  const matches = sessions.filter(s => key(s.title) === key(name));
  return matches.length === 1 ? matches[0].id : null;
}

export function releaseIntent(intent) {
  if (intent?.ending === 'discard' || intent?.kind === 'cancel') return { kind: 'cancel' };
  const { ending, kind, target, text } = intent ?? {};
  // A possible command left in the payload contradicts a "clear" ending. Never send through that conflict.
  const trailing = /\bdiscard[\s.!?,'"\u2019\u201d\u2026]*$/iu;
  const literal = ending === 'literal' && ['tell', 'message'].includes(kind) && trailing.test(text);
  if (kind === 'unclear' || typeof target !== 'string' || typeof text !== 'string' ||
      (!literal && (ending !== 'clear' || trailing.test(text))) || trailing.test(target) ||
      (kind === 'message' && /^(?:tell|switch to|back to tpm|send to|confirm|choose)\b/i.test(text.trim()))) {
    throw new UserError('Unclear command or ending. Nothing sent. Hold and speak again.');
  }
  return intent;
}

export function parseTyped(input, sessions, choosing) {
  let text = input.trim();
  if (/^cancel[.!]?$/i.test(text)) return { kind: 'cancel' };
  if (choosing) return { kind: 'choose', target: text };
  const correction = /^tell\s+([^:]+?)(?:\u2026|\.{3}|,)\s*(?:no|nej),?\s+(tell\s+[\s\S]+)$/i.exec(text);
  if (correction) text = correction[2];
  if (/^back to tpm[.!]?$/i.test(text)) return { kind: 'back' };
  if (/^(list sessions|who can I talk to)[?.!]?$/i.test(text)) return { kind: 'list' };
  const change = /^switch to\s+(.+)$/i.exec(text);
  if (change) return { kind: 'switch', target: change[1] };
  if (/^tell\s+/i.test(text)) {
    const body = text.slice(4).trim();
    // A colon makes the name explicit. Otherwise prefer the longest complete title.
    const names = ['TPM', ...sessions.map(s => s.title)].sort((a, b) => b.length - a.length);
    const full = names.find(name => key(body.slice(0, name.length)) === key(name)
      && (!body[name.length] || /[\s,:]/.test(body[name.length])));
    if (full && /^[,:]$/.test(body[full.length])) {
      return { kind: 'tell', target: full, text: body.slice(full.length + 1).trim() };
    }
    const split = full ? /^([^:,]+):\s+([\s\S]*)$/.exec(body) : /^([^:,]+)[:,]\s*([\s\S]*)$/.exec(body);
    if (split) {
      return { kind: 'tell', target: split[1].trim(), text: split[2].trim() };
    }
    const target = full ?? body.split(/\s+/)[0];
    return { kind: 'tell', target, text: body.slice(target.length).trim() };
  }
  if (/^(tell|switch|back to|send to|confirm|choose)\b/i.test(text)) {
    throw new UserError('Use "Tell name: message", "Switch to name" or "Back to TPM".');
  }
  return { kind: 'message', text };
}

function candidates(target, sessions, tpm) {
  const name = key(target);
  if (name === 'tpm') return sessions.filter(s => s.id === tpm);
  const exact = sessions.filter(s => key(s.title) === name);
  if (exact.length) return exact;
  return sessions.filter(s => key(s.title).includes(name));
}

function choose(target, choices) {
  const name = key(target).replace(/^(?:number |#)/, '');
  const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const number = /^\d+$/.test(name) ? Number(name) : words.indexOf(name) + 1;
  if (number) return choices[number - 1];
  const exact = choices.filter(s => key(s.title) === name);
  return exact.length === 1 ? exact[0] : undefined;
}

export function resolveIntent(intent, { sessions, current, tpm, pending }) {
  const { kind, target = '', text = '' } = intent ?? {};
  const needsTarget = ['switch', 'tell', 'choose'].includes(kind);
  const needsText = ['message', 'tell'].includes(kind);
  if (typeof target !== 'string' || typeof text !== 'string' ||
      needsTarget !== Boolean(target.trim()) || needsText !== Boolean(text.trim()) ||
      text.length > 8000 || target.length > 512) {
    throw new UserError('Incomplete command. Check the name and message, then try again.');
  }
  if (kind === 'cancel') return { notice: 'Cancelled. Nothing sent.' };
  if (pending) {
    const selected = kind === 'choose' && choose(target, pending.choices);
    if (!selected) throw new UserError('Choose a listed number or cancel.');
    return route(pending.intent, selected);
  }
  if (kind === 'list') return { notice: 'Choose a session from the list or use "Switch to" and its name.' };
  if (kind === 'message' || kind === 'back') {
    const session = sessions.find(s => s.id === (kind === 'back' ? tpm : current));
    if (!session) throw new UserError('Choose your TPM or switch to an available session first.');
    return route(intent, session);
  }
  if (kind !== 'switch' && kind !== 'tell') {
    throw new UserError('I could not tell who you meant. Try the session name again.');
  }
  const choices = candidates(target, sessions, tpm);
  if (!choices.length) throw new UserError('No matching session. Check the list or set your TPM.');
  if (choices.length > 1 || (key(target) !== 'tpm' && key(choices[0].title) !== key(target))) {
    return { pending: { intent, choices } };
  }
  return route(intent, choices[0]);
}

function route({ kind, text }, session) {
  if (kind === 'switch' || kind === 'back') {
    return { current: session.id, notice: `Now talking to ${session.title}.` };
  }
  return { draft: { session, text: text.trim(), once: kind === 'tell' } };
}
