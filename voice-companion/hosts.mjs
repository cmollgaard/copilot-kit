import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { readSetting, writeSetting } from './outbox/windows.mjs';
import { UserError } from './routing.mjs';

const validLabel = /^[a-z][a-z0-9_]*$/i;

export function loopback(value) {
  const url = typeof value === 'string' && URL.canParse(value) && new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.hash) {
    throw new UserError('Use a loopback AHP WebSocket URL. Forward an authenticated remote connection first.');
  }
  return url;
}

function validate(hosts) {
  if (!Array.isArray(hosts)) throw new UserError('Invalid saved AHP hosts.');
  const labels = new Set();
  return hosts.map(host => {
    if (typeof host?.label !== 'string' || !validLabel.test(host.label) ||
        (host.directTLS !== undefined && typeof host.directTLS !== 'boolean')) throw new UserError('Invalid AHP host setting.');
    const label = host.label.toLowerCase();
    if (labels.has(label)) throw new UserError('Use a distinct label for each AHP endpoint.');
    labels.add(label);
    const url = loopback(host.url);
    if (host.directTLS && (hosts.length !== 1 || url.protocol !== 'wss:' || url.pathname !== '/' ||
        [...url.searchParams.keys()].some(key => key !== 'tkn'))) {
      throw new UserError('Direct TLS requires one dedicated AHP host at a loopback wss: root URL.');
    }
    return { label: host.label, url: url.href, directTLS: host.directTLS === true };
  });
}

function savedHosts(env) {
  return validate(readSetting('hosts', [], env));
}

export function configuredHosts(env) {
  const directTLS = env.VOICE_AHP_DIRECT_TLS === '1';
  const hosts = [];
  for (const key of Object.keys(env)) {
    if (!/^VOICE_AHP_URL(?:_|$)/i.test(key)) continue;
    const match = /^VOICE_AHP_URL(?:_([A-Z][A-Z0-9_]*))?$/i.exec(key);
    if (!match) throw new UserError('Use VOICE_AHP_URL or VOICE_AHP_URL_NAME with a label starting with a letter.');
    hosts.push({ label: match[1] ?? 'Primary', url: env[key], directTLS });
  }
  if (hosts.length) return validate(hosts);
  // An environment flag must never upgrade a saved forward to a trusted direct host.
  if (directTLS) throw new UserError('Set a dedicated VOICE_AHP_URL before enabling direct TLS.');
  return env.LOCALAPPDATA ? savedHosts(env) : [];
}

export async function readEndpoint(input = process.stdin, notice = process.stderr) {
  // Terminal mode puts stdin in raw mode. Give readline no output or history.
  const prompt = createInterface({ input, terminal: Boolean(input.isTTY), historySize: 0 });
  try {
    if (input.isTTY) {
      if (!input.isRaw) throw new UserError('Cannot hide input. Use a terminal that supports private entry.');
      notice.write('Paste the full loopback WebSocket URL including any token (hidden), then press Enter.\n');
    }
    return await prompt.question('');
  } finally {
    prompt.close();
  }
}

async function update() {
  const [command, label, flag] = process.argv.slice(2);
  const directTLS = flag === '--direct-tls' && command === 'set';
  if (process.argv.length !== (directTLS ? 5 : 4) || !['set', 'remove'].includes(command) || !validLabel.test(label)) {
    throw new UserError('Use node hosts.mjs set NAME [--direct-tls] or node hosts.mjs remove NAME. Start the name with a letter.');
  }
  const url = command === 'set' ? await readEndpoint() : undefined;
  const hosts = savedHosts(process.env);
  const remaining = hosts.filter(host => host.label.toLowerCase() !== label.toLowerCase());
  if (command === 'set') remaining.push({ label, url, directTLS });
  else if (remaining.length === hosts.length) throw new UserError('No saved host has that name.');
  writeSetting('hosts', validate(remaining));
  console.log('Saved protected AHP settings. Restart the companion and any separate worker to apply them.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await update();
  } catch (error) {
    console.error(error instanceof UserError ? error.message : 'Cannot update protected AHP settings.');
    process.exitCode = 1;
  }
}
