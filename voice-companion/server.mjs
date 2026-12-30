import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Companion } from './companion.mjs';
import { windowShortcut } from './outbox/windows.mjs';
import lock from './package-lock.json' with { type: 'json' };
import manifest from './package.json' with { type: 'json' };
import { UserError } from './routing.mjs';

const assets = new Map([
  ['/', 'index.html'], ['/style.css', 'style.css'], ['/app.mjs', 'app.mjs'],
  ['/capture.mjs', 'capture.mjs'], ['/recorder.mjs', 'recorder.mjs'], ['/wave.mjs', 'wave.mjs'],
]);
const mime = { html: 'text/html', css: 'text/css', mjs: 'text/javascript' };
const shutdownError = 'Shutdown incomplete. Check the local publication and temporary kit-voice workspace before sharing this machine.';

async function packagesReady(typed, directory) {
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || (typed && pkg.optional) || (pkg.os && !pkg.os.includes(process.platform)) ||
        (pkg.cpu && !pkg.cpu.includes(process.arch))) continue;
    try {
      const installed = JSON.parse(await readFile(join(directory, path, 'package.json'), 'utf8'));
      if (installed.version !== pkg.version) return false;
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
      throw new UserError('Cannot read installed companion packages. Check folder access.');
    }
  }
  if (typed) return true;
  const platform = `${process.platform}-${process.arch}`;
  const native = join(directory, 'node_modules', '@microsoft', `copilot-sdk-${platform}`, 'prebuilds', platform);
  return existsSync(join(native, 'runtime.node')) &&
    existsSync(join(native, process.platform === 'win32' ? 'copilot-runtime.exe' : 'copilot-runtime'));
}

export async function launchOptions(args, directory = import.meta.dirname) {
  const overlay = args.includes('--overlay');
  const typed = args.includes('--typed');
  const modes = args.filter(arg => ['--live', '--overlay', '--typed'].includes(arg));
  if (modes.length > 1 || args.some(arg =>
    ![...modes, '--open', '--no-open', '--install'].includes(arg) && !(overlay && arg === '--nuget-org'))) {
    throw new UserError('Use start.cmd for examples, --typed for AHP, --live for browser voice or overlay.cmd for push-to-talk.');
  }
  const live = modes.length > 0;
  const install = live && !await packagesReady(typed, directory) ? (typed ? '--omit=optional' : '--include=optional') : undefined;
  return { live, typed, overlay, install };
}

async function loadVoice() {
  const { Voice } = await import('./voice.mjs');
  return new Voice({ port: process.env.VOICE_PUBLISH_PORT, token: process.env.VOICE_PUBLISH_TOKEN });
}

async function launch(live, desktop, typed) {
  if (!live) return serve(new Companion());
  const [{ endpointSource }, { createHosts }, voice, { Outbox }, { startWorker }] = await Promise.all([
    import('./endpoints.mjs'), import('./ahp.mjs'), typed ? undefined : loadVoice(),
    import('./outbox/store.mjs'), import('./outbox/worker.mjs'),
  ]);
  const source = endpointSource(process.env);
  const shortcut = desktop ? windowShortcut() : undefined;
  const outbox = new Outbox();
  const host = createHosts(source, outbox);
  const app = new Companion({ desktop, host, voice, shortcut, defaultName: process.env.VOICE_TPM });
  try {
    if (desktop && host.resolvePin) {
      try {
        await app.act('connect', { revision: 0 });
        console.log('Verified the requested recipient and chat. Microphone disabled.');
      } catch (error) {
        await host.close();
        if (!(error instanceof UserError)) throw error;
        app.notice = `${error.message} No recipient selected. You can still check Outbox.`;
      }
    }
    return await serve(app, { outbox, start: () => startWorker(outbox, source) });
  } catch (error) {
    outbox.close();
    await host.close();
    throw error;
  }
}

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 5_000_000) throw new UserError('Clip too large. Remove the still or record a shorter clip.');
    chunks.push(chunk);
  }
  try {
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (size > 65_536 && !['voice', 'release'].includes(input?.action)) {
      throw new UserError('Request too large. Shorten the message.');
    }
    if (input && typeof input === 'object' && !Array.isArray(input)) return input;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  throw new UserError('Invalid request.');
}

export async function serve(app, { outbox, start } = {}) {
  const capture = app.voice && !app.desktop ? '(self)' : '()';
  const secret = () => randomBytes(32).toString('base64url');
  let authorization = `Bearer ${secret()}`;
  let ticket, expires;
  let worker, stopping;
  const dispose = () => stopping ??= Promise.all([app.host?.close(), app.voice?.close(),
    Promise.resolve(worker?.stop()).finally(() => outbox?.close())]);
  function deliveries() {
    if (!outbox) return;
    try {
      return { items: outbox.list(), notice: worker?.notice };
    } catch {
      return { notice: 'Outbox unavailable. Check local storage before sending again.' };
    }
  }
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Permissions-Policy', `camera=(), microphone=${capture}, display-capture=${capture}`);
    res.setHeader('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; img-src 'self' data:; media-src blob:");
    if (req.headers.host !== address) return res.writeHead(403).end();
    const asset = assets.get(req.url);
    if (req.method === 'GET' && asset) {
      try {
        const data = await readFile(new URL(`./web/${asset}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': `${mime[asset.split('.').pop()]}; charset=utf-8` }).end(data);
      } catch {
        res.writeHead(500).end('Companion files missing. Check the installation.');
      }
      return;
    }
    if (req.method !== 'POST' || !['/api', '/open'].includes(req.url)) return res.writeHead(404).end();
    if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
      return res.writeHead(403).end();
    }
    if (req.url === '/open') {
      if (!ticket || Date.now() >= expires || req.headers.authorization !== `Bearer ${ticket}`) {
        return res.writeHead(403).end();
      }
      ticket = undefined;
      authorization = `Bearer ${secret()}`;
      return res.writeHead(200, { 'Content-Type': 'text/plain' }).end(authorization);
    }
    if (req.headers.authorization !== authorization) return res.writeHead(403).end();
    res.setHeader('Content-Type', 'application/json');
    try {
      const input = await body(req);
      if (req.headers.authorization !== authorization) return res.writeHead(403).end();
      if (!server.listening) throw new UserError('The companion is stopping.');
      if (input.action === 'health') {
        return res.end(JSON.stringify({
          disconnected: app.host?.disconnected, published: app.voice?.published, activity: app.activity,
          outbox: deliveries(),
        }));
      }
      if (input.action === 'outboxText' && outbox) {
        return res.end(JSON.stringify({ text: outbox.read(input.id).text }));
      }
      if (input.action === 'cancelDelivery' && outbox) {
        outbox.cancel(input.id, input.state);
        return res.end(JSON.stringify({ state: app.view(), outbox: deliveries() }));
      }
      if (input.action === 'stop') {
        if (app.busy || app.draft || app.pending || app.revision !== input.revision) {
          throw new UserError('Finish or cancel the pending command before stopping.');
        }
        res.setHeader('Connection', 'close');
        server.close();
        try {
          await dispose();
        } catch {
          return res.writeHead(500).end(JSON.stringify({ stopped: false, error: shutdownError }));
        }
        return res.end(JSON.stringify({ stopped: true }));
      }
      const state = await app.act(input.action, input);
      res.end(JSON.stringify({ state, outbox: deliveries() }));
    } catch (error) {
      const known = error instanceof UserError;
      res.writeHead(known ? 400 : 500).end(JSON.stringify({
        error: known ? error.message : 'Companion request failed. Check the destination before trying again.',
        state: app.view(), outbox: deliveries(),
      }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  worker = start?.();
  const address = `127.0.0.1:${server.address().port}`;
  const origin = `http://${address}`;
  return {
    origin,
    get authorization() { return authorization; },
    browserLink() {
      if (app.desktop) throw new UserError('Open the desktop companion from its tray icon.');
      // The browser can redeem this once. Never put the API credential in a URL or cookie.
      ticket = secret();
      expires = Date.now() + 30_000;
      return `${origin}/#${ticket}`;
    },
    onClose: callback => server.once('close', callback),
    async close() {
      await new Promise(resolve => server.close(resolve));
      await dispose();
    },
  };
}

function openWindow(link) {
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean).map(dir => join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(existsSync);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^VOICE_/i.test(key)));
  const options = { stdio: 'ignore', env };
  const child = edge ? spawn(edge, [`--app=${link}`, '--window-size=1060,800'], options)
    : spawn('rundll32.exe', ['url.dll,FileProtocolHandler', link], options);
  child.on('error', () => console.error('Cannot open the companion. Check your default browser.'));
  child.unref();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (Number.parseInt(process.versions.node, 10) < 24) throw new UserError('Install Node.js 24 or newer.');
    const { live, overlay, typed, install } = await launchOptions(process.argv.slice(2));
    if (install) {
      const command = `npm.cmd ci ${install} --ignore-scripts --no-fund --no-audit`;
      if (!process.argv.includes('--install')) throw new UserError(`Missing or outdated packages. Run ${command} in voice-companion.`);
      console.log('Installing the pinned companion packages from your npm registry...');
      const { status } = spawnSync(command, { cwd: import.meta.dirname, shell: true, stdio: 'inherit' });
      // npm can report success when an optional platform package is absent from a mirror.
      if (status !== 0 || !await packagesReady(typed, import.meta.dirname)) {
        const version = manifest.optionalDependencies['@microsoft/copilot-sdk'];
        throw new UserError(typed ? 'Could not install the AHP packages. Check your npm feeds.'
          : `Voice needs @microsoft/copilot-sdk ${version} and its matching Windows runtime. Check your npm feeds or use start.cmd --typed.`);
      }
    }
    const service = await launch(live, overlay, typed);
    if (overlay) {
      try {
        const { runDesktop } = await import('./desktop/launch.mjs');
        await runDesktop(service);
      } finally {
        await service.close();
      }
    } else {
      console.log(`Voice companion | ${live ? 'Live controls enabled' : 'Offline trial'} | ${service.origin}`);
      if (process.stdin.isTTY) {
        console.log('Press Enter here to reopen the browser and disconnect the old page.');
        const reopen = () => openWindow(service.browserLink());
        process.stdin.on('data', reopen);
        service.onClose(() => {
          process.stdin.off('data', reopen);
          process.stdin.pause();
        });
      }
      console.log('Press Ctrl+C here to stop.');
      process.once('SIGINT', async () => {
        try {
          await service.close();
        } catch {
          console.error(shutdownError);
          process.exitCode = 1;
        }
      });
      if (process.argv.includes('--open') && !process.argv.includes('--no-open')) openWindow(service.browserLink());
    }
  } catch (error) {
    console.error(error instanceof UserError ? error.message : 'Startup failed. Run npm.cmd ci in the voice-companion folder.');
    process.exitCode = 1;
  }
}
