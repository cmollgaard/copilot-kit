import { execFile } from 'node:child_process';
import { hash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect as openPipe } from 'node:net';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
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

class Unconfirmed extends UserError {}

function loopback(value) {
  const url = URL.canParse(value) && new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.hash) {
    throw new UserError('Use a loopback AHP WebSocket URL. Forward an authenticated remote connection first.');
  }
  return url;
}

async function discoverEditors() {
  try {
    // The CLI's machine-readable result includes connection tokens. Never print or persist it.
    const { stdout } = await promisify(execFile)('code-tunnel.exe', ['agent', 'endpoints', '--log', 'off'], {
      timeout, windowsHide: true,
    });
    return JSON.parse(stdout).endpoints;
  } catch {
    throw new UserError('Cannot discover local sessions. Check that a current VS Code CLI is on PATH.');
  }
}

function editorHosts(entries) {
  const hosts = new Map();
  for (const entry of entries) {
    if (entry?.schemaVersion !== 2 || entry.type !== 'editor' || entry.endpoint?.type !== 'socket' ||
        !Number.isSafeInteger(entry.pid) || entry.pid < 1 || typeof entry.instanceId !== 'string' || !entry.instanceId ||
        typeof entry.connectionToken !== 'string' || !entry.connectionToken ||
        typeof entry.endpoint.path !== 'string' || !/^\\\\\.\\pipe\\vscode-agent-host-[a-z0-9._-]+$/i.test(entry.endpoint.path)) continue;
    const identity = `editor:${entry.pid}:${entry.instanceId}`;
    const url = new URL('ws://localhost/');
    url.searchParams.set('tkn', entry.connectionToken);
    hosts.set(identity, { identity, label: `VS Code ${shortId(identity)}`, url, pipe: entry.endpoint.path });
  }
  if (!hosts.size) throw new UserError('No local VS Code Agent Host found. Open the Agents window and try again.');
  return [...hosts.values()];
}

async function list({ client, clientId, label, identity }) {
  const sessions = new Map();
  const cursors = new Set();
  let cursor;
  do {
    const page = await client.request('listSessions', { channel: 'ahp-root://', limit: 100, cursor });
    for (const s of page.items) {
      // VS Code also lists provider-specific resources that cannot be addressed as AHP sessions.
      if (!/^ahp-session:\/[^/]/.test(s.resource) || s.status & archived || !s.title?.trim()) continue;
      const id = hash('sha256', `${identity}\n${s.resource}\n${s.createdAt}`);
      const project = s.project?.displayName ?? s.provider;
      sessions.set(id, {
        id, title: s.title, detail: `${label} / ${project} / ${id.slice(0, 6)}`,
        clientId, resource: s.resource, provider: s.provider, project,
      });
    }
    cursor = page.nextCursor;
    if (cursors.has(cursor) || cursors.size >= 100) throw new UserError('The session list could not be read completely.');
    cursors.add(cursor);
  } while (cursor);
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
    clientId: session.clientId, sessionTitle: state.title, resource: channel,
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

async function send(client, session, preview, subscription, text) {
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

export function createHosts(endpoints = {}, discover = discoverEditors) {
  let hosts = Object.entries(endpoints).map(([label, url]) => ({ label, identity: label, url: loopback(url) }));
  const localEditors = !hosts.length;
  const connections = new Map();
  function disconnect({ socket, client }) {
    socket.terminate();
    return client.shutdown();
  }
  async function close() {
    const active = [...connections.values()];
    connections.clear();
    await Promise.all(active.map(disconnect));
  }

  async function connect({ label, identity, url, pipe }) {
    const clientId = `voice-${randomUUID()}`;
    const socket = new WebSocket(url, {
      handshakeTimeout: timeout,
      createConnection: pipe ? () => openPipe(pipe) : undefined,
    });
    await once(socket, 'open');
    const client = new AhpClient(WebSocketTransport.fromSocket(socket), { requestTimeoutMs: timeout });
    const connection = { clientId, client, socket, label, identity };
    connections.set(clientId, connection);
    client.connect();
    const init = await client.initialize({ clientId, protocolVersions: SUPPORTED_PROTOCOL_VERSIONS });
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(init.protocolVersion)) {
      throw new UserError('That host selected an unsupported AHP version.');
    }
    return list(connection);
  }

  // Never reconnect between selection, preview and approval, even if a forward is rebound.
  async function withSession(session, operation) {
    const connection = connections.get(session.clientId);
    if (connection?.client.connectionState.status !== 'connected') throw new UserError('Host disconnected. Refresh the list.');
    try {
      return await operation(connection.client);
    } catch (error) {
      if (error instanceof Unconfirmed) await disconnect(connection);
      throw hostError(error);
    }
  }
  return {
    close, localEditors,
    get disconnected() {
      return connections.size !== hosts.length ||
        [...connections.values()].some(({ client }) => client.connectionState.status !== 'connected');
    },
    async list() {
      await close();
      try {
        if (localEditors) hosts = editorHosts(await discover());
        const sessions = [];
        for (const host of hosts) sessions.push(...await connect(host));
        return sessions;
      } catch (error) {
        await close();
        throw hostError(error);
      }
    },
    review: (session, { automatic = false, named = false } = {}) => withSession(session, async client => {
      if (automatic) {
        // Recheck the live catalog without reconnecting or changing the user's numbered choices.
        const live = (await Promise.all([...connections.values()].map(list))).flat();
        if (!live.some(s => s.id === session.id && s.clientId === session.clientId && s.title === session.title) ||
            (named && findDefault(live, session.title) !== session.id)) throw new UserError(unavailable);
      }
      const target = await destination(client, session);
      return withChat(client, target, chat => chat);
    }),
    send: (session, preview, text) => withSession(session, client => {
      if (preview.clientId !== session.clientId) throw new UserError(unavailable);
      return withChat(client, preview, (chat, subscription) => send(client, session, chat, subscription, text));
    }),
  };
}
