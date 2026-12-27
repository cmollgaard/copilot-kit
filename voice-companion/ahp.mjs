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
const unavailable = 'The destination changed or is not writable. Refresh the session list.';
const unknown = 'Delivery unconfirmed. Check the chat before trying again.';
const disconnected = 'Host disconnected. Refresh the session list.';
const incomplete = 'The session list could not be read completely.';

class Unconfirmed extends UserError {}

async function list({ client, clientId, label }) {
  const sessions = new Map();
  const cursors = new Set();
  let cursor;
  do {
    const page = await client.request('listSessions', { channel: 'ahp-root://', limit: 100, cursor });
    if (!Array.isArray(page?.items)) throw new UserError(incomplete);
    for (const s of page.items) {
      if (typeof s?.resource !== 'string') throw new UserError(incomplete);
      if (!/^ahp-session:\/[^/]/.test(s.resource) || s.status & archived || !s.title?.trim()) continue;
      if (sessions.has(s.resource) || !s.createdAt || !s.provider || !Number.isInteger(s.status)) {
        throw new UserError(incomplete);
      }
      // Keep the display code recognizable, but never use it to rebind a connection.
      const key = `${s.resource}\n${s.createdAt}`;
      const id = hash('sha256', `${clientId}\n${key}`);
      const project = s.project?.displayName ?? s.provider;
      sessions.set(s.resource, {
        id, title: s.title, detail: `${label} / ${project} / ${shortId(`${label}\n${key}`)}`,
        clientId, resource: s.resource, provider: s.provider, project,
      });
    }
    cursor = page.nextCursor;
    if (cursor === undefined) break;
    if (typeof cursor !== 'string' || !cursor || cursors.has(cursor) || cursors.size >= 100) throw new UserError(incomplete);
    cursors.add(cursor);
  } while (true);
  return [...sessions.values()];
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
      (state.project?.displayName ?? state.provider) !== session.project) {
    throw new UserError(unavailable);
  }
  const { chats, defaultChat } = state;
  const channel = defaultChat ?? (chats.length === 1 ? chats[0].resource : undefined);
  const chat = chats.find(item => item.resource === channel);
  if (!chat || !/^ahp-chat:\/[^/]/.test(channel)) {
    throw new UserError('No unambiguous existing chat. Select a default chat on the host first.');
  }
  if (!writable(chat)) throw new UserError(unavailable);
  const waiting = (chat.status & inputNeeded) === inputNeeded || Boolean(state.inputNeeded?.some(item => item.chat === channel));
  return {
    sessionTitle: state.title, resource: channel,
    title: chat.title, label: `${chat.title || 'Default chat'} / ${shortId(channel)}`,
    waiting, queued: waiting || Boolean(chat.status & running),
  };
}

async function withChat(client, target, operation) {
  const { result: { snapshot }, subscription } = await client.subscribe(target.resource, { view: { turns: 0 } });
  try {
    const chat = snapshot?.state;
    if (snapshot?.resource !== target.resource || !writable(chat) || chat.resource !== target.resource ||
        chat.title !== target.title) throw new UserError(unavailable);
    const waiting = target.waiting || (chat.status & inputNeeded) === inputNeeded;
    const queued = target.queued || waiting || Boolean((chat.status & running) || chat.activeTurn || chat.queuedMessages?.length);
    return await operation({ ...target, queued, waiting }, subscription);
  } finally {
    await client.unsubscribe(target.resource);
  }
}

async function send(client, session, preview, subscription, text, checkConnected) {
  const latest = await destination(client, session);
  if (latest.resource !== preview.resource || latest.title !== preview.title ||
      latest.sessionTitle !== preview.sessionTitle) throw new UserError(unavailable);

  const queued = preview.queued || latest.queued;
  const id = randomUUID();
  const message = { text, origin: { kind: MessageKind.User } };
  // A fresh pending ID appends a follow-up without steering or replacing existing work.
  const request = queued
    ? { type: ActionType.ChatPendingMessageSet, id, kind: PendingMessageKind.Queued, message }
    : { type: ActionType.ChatTurnStarted, turnId: id, startedAt: new Date().toISOString(), message };
  checkConnected();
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

export function createHosts(source) {
  const connections = new Map();
  const sessions = new WeakMap();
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
    const socket = await open();
    const client = new AhpClient(WebSocketTransport.fromSocket(socket), { requestTimeoutMs: timeout });
    connections.set(clientId, { clientId, client, socket, label });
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

  return {
    label: source.label, loadLabel: source.loadLabel, close,
    get disconnected() { return isDisconnected(); },
    async list() {
      const live = await catalog({ refresh: true });
      return live.map(session => {
        const { id, title, detail } = session;
        const summary = { id, title, detail };
        sessions.set(summary, session);
        return summary;
      });
    },
    resolvePin: source.pin && ((list, name) => {
      const matches = list.filter(s => sessions.get(s).resource === source.pin);
      if (matches.length !== 1 || matches[0].title !== name) {
        throw new UserError('The requested local TPM could not be matched. No other session was selected.');
      }
      return matches[0];
    }),
    review: (summary, { automatic = false, named = false } = {}) => withSession(summary, async (client, session) => {
      if (automatic) {
        // Recheck the live catalog without reconnecting or changing the user's numbered choices.
        const live = await catalog();
        if (!live.some(s => s.id === session.id && s.title === summary.title) ||
            (named && findDefault(live, summary.title) !== session.id)) throw new UserError(unavailable);
      }
      const target = await destination(client, session);
      const chat = await withChat(client, target, chat => chat);
      checkConnected();
      if (automatic) {
        const pinned = session.voiceChat;
        if (chat.sessionTitle !== summary.title ||
            (pinned && (pinned.resource !== chat.resource || pinned.title !== chat.title))) throw new UserError(unavailable);
        session.voiceChat = chat;
      }
      const review = { label: chat.label, queued: chat.queued, waiting: chat.waiting };
      if (chat.sessionTitle !== summary.title) review.updatedTitle = chat.sessionTitle;
      // Only the original review object can redeem this connection, session and chat.
      reviews.set(review, { session, chat });
      return review;
    }),
    send: (summary, review, text) => withSession(summary, (client, session) => {
      const bound = reviews.get(review);
      if (bound?.session !== session) throw new UserError(unavailable);
      reviews.delete(review);
      return withChat(client, bound.chat, (chat, subscription) => send(client, session, chat, subscription, text, checkConnected));
    }),
  };
}
