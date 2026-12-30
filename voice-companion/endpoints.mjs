import { execFile } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { connect as openPipe } from 'node:net';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { configuredHosts, loopback } from './hosts.mjs';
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
              if (!owner.startsWith(`${editor.pid}/`)) throw new UserError('Local Agent Host has changed. Refresh sessions.');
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

export async function discoverLocal(run = promisify(execFile)) {
  const channels = [['code-tunnel.exe', 'Stable'], ['code-tunnel-insiders.exe', 'Insiders']];
  const lists = await Promise.all(channels.map(async ([cli, channel]) => {
    try {
      // Registry output contains connection tokens. Never print or persist it.
      const { stdout } = await run(cli, ['agent', 'endpoints', '--log', 'off'], { timeout, windowsHide: true });
      return JSON.parse(stdout).endpoints.map(entry => ({ ...entry, channel }));
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw new UserError(`Cannot discover VS Code ${channel} hosts. Check the CLI and refresh sessions.`);
    }
  }));
  if (!lists.some(Boolean)) throw new UserError('Put the Stable or Insiders VS Code CLI on PATH or configure an AHP host.');
  return lists.flat().filter(Boolean);
}

function localEndpoints(entries) {
  const incomplete = 'Incomplete VS Code host discovery. Check the editor and refresh sessions.';
  if (!Array.isArray(entries)) throw new UserError(incomplete);
  const hosts = new Map(), addresses = new Set();
  for (const entry of entries) {
    if (entry?.schemaVersion !== 2 ||
        !Number.isSafeInteger(entry.pid) || entry.pid < 1 || typeof entry.instanceId !== 'string' || !entry.instanceId ||
        typeof entry.connectionToken !== 'string' || !entry.connectionToken.trim()) throw new UserError(incomplete);
    const transport = entry.endpoint;
    let address, editor, url;
    if (entry.type === 'editor' && transport?.type === 'socket' && typeof transport.path === 'string' &&
        /^\\\\\.\\pipe\\vscode-agent-host-[a-z0-9._-]+$/i.test(transport.path)) {
      address = transport.path.toLowerCase();
      url = new URL('ws://localhost/');
      editor = entry;
    } else if (entry.type === 'standalone' && transport?.type === 'tcp' &&
        ['127.0.0.1', '::1', '[::1]'].includes(transport.host) &&
        Number.isInteger(transport.port) && transport.port > 0 && transport.port <= 65535) {
      url = loopback(`ws://${transport.host === '::1' ? '[::1]' : transport.host}:${transport.port}/`);
      address = url.href;
    } else throw new UserError(incomplete);
    const identity = `${entry.type}:${entry.pid}:${entry.instanceId}`;
    const prior = hosts.get(identity);
    if (prior && prior.address === address && prior.token === entry.connectionToken) continue;
    if (prior || addresses.has(address)) {
      throw new UserError('Conflicting VS Code endpoints. Refresh sessions.');
    }
    addresses.add(address);
    url.searchParams.set('tkn', entry.connectionToken);
    const label = `VS Code ${entry.channel ?? 'Stable'}${editor ? '' : ' standalone'} ${hash('sha256', identity).slice(0, 6)}`;
    hosts.set(identity, { address, token: entry.connectionToken, host: endpoint(label, url, { editor }) });
  }
  if (!hosts.size) throw new UserError('No local VS Code Agent Host found. Open the Agents window and try again.');
  return [...hosts.values()].map(entry => entry.host);
}

export function endpointSource(env, { discover = discoverLocal } = {}) {
  const pin = env.VOICE_TPM_SESSION;
  const configured = configuredHosts(env).map(({ label, url, directTLS }) => endpoint(label, url, { directTLS }));
  if (configured.length) {
    return {
      label: 'Configured AHP hosts', loadLabel: 'Load AHP sessions', pin,
      discover: () => configured,
    };
  }
  return {
    label: 'Local VS Code Agent Host', loadLabel: 'Load VS Code sessions', pin,
    discover: async () => localEndpoints(await discover()),
  };
}
