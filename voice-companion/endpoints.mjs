import { execFile } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { connect as openPipe } from 'node:net';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { pipeOwner } from './outbox/windows.mjs';
import { UserError } from './routing.mjs';

const timeout = 10_000;

function endpoint(label, url, { editor, directTLS } = {}) {
  return {
    label,
    async open() {
      let peer = null;
      const socket = new WebSocket(url, {
        handshakeTimeout: timeout,
        rejectUnauthorized: true,
        createConnection: editor ? () => openPipe(editor.endpoint.path) : undefined,
        finishRequest: editor ? request => request.once('socket', stream => {
          const identify = async () => {
            try {
              const owner = await pipeOwner(stream);
              peer = hash('sha256', JSON.stringify(['pipe', owner, editor.instanceId, editor.endpoint.path]));
              request.end();
            } catch (error) {
              request.destroy(error);
            }
          };
          if (stream.connecting) stream.once('connect', identify);
          else identify();
        }) : undefined,
      });
      // A forwarding service's certificate would identify the proxy, not the AHP host.
      if (directTLS) socket.once('upgrade', response => {
        const tls = response.socket;
        const certificate = tls.authorized && tls.getPeerCertificate()?.raw;
        if (certificate) peer = hash('sha256', certificate);
      });
      await once(socket, 'open');
      return { socket, peer };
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
    hosts.set(identity, endpoint(`VS Code ${hash('sha256', identity).slice(0, 6)}`, url, { editor: entry }));
  }
  if (!hosts.size) throw new UserError('No local VS Code Agent Host found. Open the Agents window and try again.');
  return [...hosts.values()];
}

export function endpointSource(env, { desktop = false, discover = discoverEditors } = {}) {
  const pin = desktop && env.VOICE_TPM_SESSION;
  const directTLS = env.VOICE_AHP_DIRECT_TLS === '1';
  const configured = new Map();
  for (const key of Object.keys(env)) {
    if (!/^VOICE_AHP_URL(?:_|$)/i.test(key)) continue;
    const match = /^VOICE_AHP_URL(?:_([A-Z][A-Z0-9_]*))?$/i.exec(key);
    if (!match) throw new UserError('Use VOICE_AHP_URL or VOICE_AHP_URL_NAME with a label starting with a letter.');
    const label = match[1] ?? 'Primary';
    if (configured.has(label.toLowerCase())) throw new UserError('Use a distinct label for each AHP endpoint.');
    const url = loopback(env[key]);
    if (directTLS && (url.protocol !== 'wss:' || url.pathname !== '/' || configured.size ||
        [...url.searchParams.keys()].some(key => key !== 'tkn'))) {
      throw new UserError('Direct TLS requires one dedicated AHP host at a loopback wss: root URL.');
    }
    configured.set(label.toLowerCase(), endpoint(label, url, { directTLS }));
  }
  if (configured.size) {
    if (pin) throw new UserError('A pinned local TPM requires local VS Code discovery.');
    return {
      label: 'Configured AHP hosts', loadLabel: 'Load AHP sessions',
      discover: () => [...configured.values()],
    };
  }
  if (directTLS) throw new UserError('Set a dedicated VOICE_AHP_URL before enabling direct TLS.');
  return {
    label: 'Local VS Code Agent Host', loadLabel: 'Load VS Code sessions', pin,
    discover: async () => editorEndpoints(await discover()),
  };
}
