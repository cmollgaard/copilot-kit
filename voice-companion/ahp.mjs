import { hash, randomUUID } from 'node:crypto';
import { ActionType, MessageKind, PendingMessageKind, SUPPORTED_PROTOCOL_VERSIONS } from '@microsoft/agent-host-protocol';
import { AhpClient } from '@microsoft/agent-host-protocol/client';
import { WebSocketTransport } from '@microsoft/agent-host-protocol/ws';
import { findDefault, UserError } from './routing.mjs';

const timeout = 10_000;
// AHP SessionStatus is a compile-time const enum, not a JavaScript export.
const idle = 1, running = 8, inputNeeded = 24, read = 32, archived = 64;
const available = status => [idle, running, inputNeeded].some(flag => status === flag || status === (flag | read));
const shortId = resource => hash('sha256', resource).slice(0, 6);
const digest = (...values) => hash('sha256', JSON.stringify(values));
const unavailable = 'The destination changed or is not writable. Refresh the session list.';
const unknown = 'Delivery unconfirmed. Check the chat before trying again.';
const disconnected = 'Host disconnected. Refresh the session list.';
const incomplete = 'The session list could not be read completely.';

class Unconfirmed extends UserError {}

async function list({ client, clientId, label, peer }) {
  const sessions = new Map();
  const cursors = new Set();
  let cursor;
  do {
    const page = await client.request('listSessions', { channel: 'ahp-root://', limit: 100, cursor });
    if (!Array.isArray(page?.items)) throw new UserError(incomplete);
    for (const s of page.items) {
      if (typeof s?.resource !== 'string') throw new UserError(incomplete);
      if (!/^ahp-session:\/[^/]/.test(s.resource) || s.status & archived || !s.title?.trim()) continue;
      if (sessions.has(s.resource) || typeof s.createdAt !== 'string' || !s.createdAt.trim() ||
          typeof s.provider !== 'string' || !s.provider.trim() || !Number.isInteger(s.status)) {
        throw new UserError(incomplete);
      }
      // Keep the display code recognizable, but never use it to rebind a connection.
      const key = `${s.resource}\n${s.createdAt}`;
      const id = hash('sha256', `${clientId}\n${key}`);
      const code = shortId(`${label}\n${key}`);
      const project = s.project?.displayName ?? s.provider;
      sessions.set(s.resource, {
        id, title: s.title, detail: `${label} / ${project} / ${code}`,
        clientId, resource: s.resource, provider: s.provider, project, projectUri: s.project?.uri,
        code, peer, key: digest(s.resource, s.createdAt, s.provider, project, s.project?.uri),
      });
    }
    cursor = page.nextCursor;
    if (cursor === undefined) break;
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || cursors.size >= 100) throw new UserError(incomplete);
    cursors.add(cursor);
  } while (true);
  return [...sessions.values()];
}

function binding(session, chat, named) {
  return {
    peer: session.peer, session: digest(session.resource), code: session.code, queued: chat.queued, named,
    destination: digest(session.peer, session.resource, chat.resource),
    check: digest(session.key, chat.sessionTitle, chat.title, chat.provider),
  };
}

function writable(chat) {
  return chat && available(chat.status) && (chat.interactivity === undefined || chat.interactivity === 'full');
}

async function destination(client, session) {
  const { result: { snapshot } } = await client.subscribe(session.resource);
  await client.unsubscribe(session.resource);
  const state = snapshot?.state;
  if (snapshot?.resource !== session.resource || state?.lifecycle !== 'ready' || !available(state.status) ||
      !state.title?.trim() || state.provider !== session.provider ||
      (state.project?.displayName ?? state.provider) !== session.project || state.project?.uri !== session.projectUri) {
    throw new UserError(unavailable);
  }
  const { chats, defaultChat } = state;
  if (!Array.isArray(chats)) throw new UserError(unavailable);
  const channel = defaultChat ?? (chats.length === 1 ? chats[0].resource : undefined);
  const matches = chats.filter(item => item.resource === channel);
  if (matches.length !== 1 || !/^ahp-chat:\/[^/]/.test(channel)) {
    throw new UserError('No unambiguous existing chat. Select a default chat on the host first.');
  }
  const [chat] = matches;
  if (!writable(chat)) throw new UserError(unavailable);
  const waiting = (chat.status & inputNeeded) === inputNeeded || Boolean(state.inputNeeded?.some(item => item.chat === channel));
  return {
    sessionTitle: state.title, resource: channel, provider: chat.provider,
    title: chat.title, label: `${chat.title || 'Default chat'} / ${shortId(channel)}`,
    waiting, queued: waiting || Boolean(chat.status & running),
  };
}

async function withChat(client, target, operation) {
  const { result: { snapshot }, subscription } = await client.subscribe(target.resource, { view: { turns: 0 } });
  try {
    const chat = snapshot?.state;
    if (snapshot?.resource !== target.resource || !writable(chat) || chat.resource !== target.resource ||
        chat.title !== target.title || chat.provider !== target.provider) throw new UserError(unavailable);
    const waiting = target.waiting || (chat.status & inputNeeded) === inputNeeded;
    const queued = target.queued || waiting || Boolean((chat.status & running) || chat.activeTurn || chat.queuedMessages?.length);
    return await operation({ ...target, queued, waiting }, subscription);
  } finally {
    await client.unsubscribe(target.resource);
  }
}

async function dispatch(client, session, preview, subscription, text, id) {
  const { queued } = preview;
  const message = { text, origin: { kind: MessageKind.User } };
  // A fresh pending ID appends a follow-up without steering or replacing existing work.
  const request = queued
    ? { type: ActionType.ChatPendingMessageSet, id, kind: PendingMessageKind.Queued, message }
    : { type: ActionType.ChatTurnStarted, turnId: id, startedAt: new Date().toISOString(), message };
  let timer;
  try {
    const { clientSeq } = client.dispatch(preview.resource, request);
    // dispatchAction is a notification, not an acknowledgement.
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Unconfirmed(unknown)), timeout);
    });
    while (true) {
      const { done, value: event } = await Promise.race([subscription.next(), deadline]);
      if (done) throw new Unconfirmed(unknown);
      if (event.type !== 'action') continue;
      const { origin, action, channel, rejectionReason } = event.params;
      if (channel !== preview.resource ||
          origin?.clientId !== session.clientId || origin.clientSeq !== clientSeq) continue;
      if (rejectionReason !== undefined) throw new UserError(queued
        ? 'The host rejected the queued follow-up. No direct send attempted.' : 'The host rejected the turn. Check the chat.');
      if (action.type !== request.type || action.message?.text !== text) continue;
      if (queued && action.id === id && action.kind === PendingMessageKind.Queued) return 'queued';
      if (!queued && action.turnId === id) return 'started';
    }
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new Unconfirmed(unknown);
  } finally {
    clearTimeout(timer);
  }
}

function hostError(error) {
  return error instanceof UserError ? error :
    new UserError('AHP request failed. Check the Agent Host and session access.');
}

export function createHosts(source, outbox) {
  const connections = new Map();
  const sessions = new Map();
  const reviews = new WeakMap();
  let expected = 0;
  const isDisconnected = () => !expected || connections.size !== expected ||
    [...connections.values()].some(({ client, socket }) =>
      client.connectionState.status !== 'connected' || socket.readyState !== socket.OPEN);
  function checkConnected() {
    if (isDisconnected()) throw new UserError(disconnected);
  }

  function disconnect({ socket, client }) {
    socket.terminate();
    return client.shutdown();
  }
  async function close() {
    const active = [...connections.values()];
    connections.clear();
    expected = 0;
    await Promise.all(active.map(disconnect));
  }

  async function connect({ label, open }) {
    const clientId = `voice-${randomUUID()}`;
    const { socket, peer } = await open();
    const client = new AhpClient(WebSocketTransport.fromSocket(socket), { requestTimeoutMs: timeout });
    connections.set(clientId, { clientId, client, socket, label, peer });
    client.connect();
    const init = await client.initialize({ clientId, protocolVersions: SUPPORTED_PROTOCOL_VERSIONS });
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(init.protocolVersion)) {
      throw new UserError('That host selected an unsupported AHP version.');
    }
  }

  async function catalog({ refresh = false } = {}) {
    try {
      if (refresh) {
        await close();
        const endpoints = await source.discover();
        expected = endpoints.length;
        for (const endpoint of endpoints) await connect(endpoint);
      }
      checkConnected();
      const live = (await Promise.all([...connections.values()].map(list))).flat();
      checkConnected();
      return live;
    } catch (error) {
      // A partial catalog could turn an ambiguous recipient into an apparent exact match.
      await close();
      throw hostError(error);
    }
  }

  async function withSession(summary, operation) {
    const session = sessions.get(summary);
    const connection = connections.get(session?.clientId);
    if (!connection) throw new UserError(unavailable);
    checkConnected();
    try {
      return await operation(connection.client, session);
    } catch (error) {
      if (error instanceof Unconfirmed) await close();
      throw hostError(error);
    }
  }

  async function checkSession(session, title, named) {
    const live = await catalog();
    if (!live.some(s => s.id === session.id && s.key === session.key && s.title === title) ||
        (session.pinned && live.filter(s => s.resource === session.resource).length !== 1) ||
        (named && findDefault(live, title) !== session.id)) throw new UserError(unavailable);
  }

  async function review(summary, { automatic = false, named = false } = {}) {
    const session = sessions.get(summary);
    if (!session) throw new UserError(unavailable);
    let chat;
    if (outbox && isDisconnected()) {
      // Offline review is limited to a chat checked on this exact selection, never a title lookup.
      chat = session.verified;
      if (!chat || chat.sessionTitle !== summary.title) throw new UserError(disconnected);
    } else {
      chat = await withSession(summary, async client => {
        if (automatic) await checkSession(session, summary.title, named);
        return withChat(client, await destination(client, session), chat => chat);
      });
      checkConnected();
    }
    if (automatic) {
      const pinned = session.voiceChat;
      if (chat.sessionTitle !== summary.title ||
          (pinned && (pinned.resource !== chat.resource || pinned.title !== chat.title ||
            pinned.provider !== chat.provider))) throw new UserError(unavailable);
      session.voiceChat = chat;
    }
    session.verified = chat;
    const result = { label: chat.label, queued: chat.queued, waiting: chat.waiting };
    if (chat.sessionTitle !== summary.title) result.updatedTitle = chat.sessionTitle;
    if (outbox) result.offline = session.peer ? 'waiting' : 'review';
    reviews.set(result, { session, chat, named });
    return result;
  }

  async function deliver(summary, chat, text, item, signal) {
    if (item && isDisconnected()) {
      if (item.state === 'checking') outbox.hold(item.id);
      return outbox.status(item.id);
    }
    try {
      return await withSession(summary, async (client, session) => {
        if (item) await checkSession(session, chat.sessionTitle, item.named);
        return withChat(client, chat, async (current, subscription) => {
          const latest = await destination(client, session);
          if (latest.resource !== chat.resource || latest.title !== chat.title ||
              latest.provider !== chat.provider || latest.sessionTitle !== chat.sessionTitle) throw new UserError(unavailable);
          current.queued ||= latest.queued;
          checkConnected();
          if (signal?.aborted) return;
          const write = id => dispatch(client, session, current, subscription, text, id);
          return item ? outbox.dispatch(item, write) : write(randomUUID());
        });
      });
    } catch (error) {
      if (item) {
        let status = outbox.status(item.id);
        if (status === 'checking' || (status === 'waiting' && !isDisconnected())) {
          outbox.hold(item.id);
          status = outbox.status(item.id);
        }
        if (status === 'review' && !isDisconnected()) {
          throw new UserError('Could not verify the recipient. Check the saved message in Outbox.');
        }
        if (status !== 'uncertain') return status;
      }
      throw error;
    }
  }

  return {
    label: source.label, loadLabel: source.loadLabel, close,
    get disconnected() { return isDisconnected(); },
    canWait: outbox && (summary => Boolean(sessions.get(summary)?.verified)),
    async list() {
      sessions.clear();
      const live = await catalog({ refresh: true });
      return live.map(session => {
        const { id, title, detail } = session;
        const summary = { id, title, detail };
        sessions.set(summary, session);
        return summary;
      });
    },
    resolvePin: source.pin !== undefined && ((list, name) => {
      const matches = list.filter(s => sessions.get(s).resource === source.pin);
      if (matches.length !== 1 || matches[0].title !== name) {
        throw new UserError('The requested TPM could not be matched on exactly one host. No other session was selected.');
      }
      sessions.get(matches[0]).pinned = true;
      return matches[0];
    }),
    review,
    async send(summary, reference, text) {
      const bound = reviews.get(reference);
      if (!bound || bound.session !== sessions.get(summary)) throw new UserError(unavailable);
      reviews.delete(reference);
      const item = outbox?.approve(binding(bound.session, bound.chat, bound.named), text, !isDisconnected());
      return deliver(summary, bound.chat, text, item && { ...item, named: bound.named });
    },
    async resume({ id, target, text }, signal) {
      const peers = [...connections.values()].filter(c => c.peer === target.peer);
      const candidates = [...sessions].filter(([, s]) => digest(s.resource) === target.session);
      const matches = candidates.filter(([, s]) => s.peer === target.peer);
      if (!target.peer || peers.length > 1 || (!peers.length && candidates.length)) return outbox.hold(id);
      // A different host can be online while this one is missing, or a session may not yet be published.
      if (!matches.length) return;
      if (matches.length !== 1) return outbox.hold(id);
      const [[summary, session]] = matches;
      const chat = await withSession(summary, client => destination(client, session));
      const live = binding(session, chat);
      if (live.destination !== target.destination || live.check !== target.check) return outbox.hold(id);
      return deliver(summary, { ...chat, queued: chat.queued || target.queued }, text, { id, named: target.named }, signal);
    },
  };
}
