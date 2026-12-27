import { execFile } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { connect as openPipe } from 'node:net';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { UserError } from './routing.mjs';

const timeout = 10_000;

function endpoint(label, url, pipe) {
  return {
    label,
    async open() {
      const socket = new WebSocket(url, {
        handshakeTimeout: timeout,
        createConnection: pipe ? () => openPipe(pipe) : undefined,
      });
      await once(socket, 'open');
      return socket;
    },
  };
}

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

function editorEndpoints(entries) {
  const incomplete = 'Incomplete VS Code host discovery. Check the editor and refresh sessions.';
  if (!Array.isArray(entries)) throw new UserError(incomplete);
  const hosts = new Map();
  for (const entry of entries) {
    if (typeof entry?.type !== 'string' || !entry.type) throw new UserError(incomplete);
    if (entry.type !== 'editor') continue;
    if (entry.schemaVersion !== 2 || entry.endpoint?.type !== 'socket' ||
        !Number.isSafeInteger(entry.pid) || entry.pid < 1 || typeof entry.instanceId !== 'string' || !entry.instanceId ||
        typeof entry.connectionToken !== 'string' || !entry.connectionToken ||
        typeof entry.endpoint.path !== 'string' || !/^\\\\\.\\pipe\\vscode-agent-host-[a-z0-9._-]+$/i.test(entry.endpoint.path)) {
      throw new UserError(incomplete);
    }
    const identity = `editor:${entry.pid}:${entry.instanceId}`;
    if (hosts.has(identity)) throw new UserError('Duplicate VS Code host. Refresh sessions.');
    const url = new URL('ws://localhost/');
    url.searchParams.set('tkn', entry.connectionToken);
    hosts.set(identity, endpoint(`VS Code ${hash('sha256', identity).slice(0, 6)}`, url, entry.endpoint.path));
  }
  if (!hosts.size) throw new UserError('No local VS Code Agent Host found. Open the Agents window and try again.');
  return [...hosts.values()];
}

export function endpointSource(env, { desktop = false, discover = discoverEditors } = {}) {
  const pin = desktop && env.VOICE_TPM_SESSION;
  const configured = new Map();
  for (const key of Object.keys(env)) {
    if (!/^VOICE_AHP_URL(?:_|$)/i.test(key)) continue;
    const match = /^VOICE_AHP_URL(?:_([A-Z][A-Z0-9_]*))?$/i.exec(key);
    if (!match) throw new UserError('Use VOICE_AHP_URL or VOICE_AHP_URL_NAME with a label starting with a letter.');
    const label = match[1] ?? 'Primary';
    if (configured.has(label.toLowerCase())) throw new UserError('Use a distinct label for each AHP endpoint.');
    configured.set(label.toLowerCase(), endpoint(label, loopback(env[key])));
  }
  if (configured.size) {
    if (pin) throw new UserError('A pinned local TPM requires local VS Code discovery.');
    return {
      label: 'Configured AHP hosts', loadLabel: 'Load AHP sessions',
      discover: () => [...configured.values()],
    };
  }
  return {
    label: 'Local VS Code Agent Host', loadLabel: 'Load VS Code sessions', pin,
    discover: async () => editorEndpoints(await discover()),
  };
}
