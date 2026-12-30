import { execFile, spawn } from 'node:child_process';
import { hash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { UserError } from '../routing.mjs';

const exec = promisify(execFile);
const { version, sha512 } = manifest.webView2;
const output = join(import.meta.dirname, '..', 'node_modules', '.voice-overlay', `${version}-${process.arch}`);
const managed = ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll'];
const packageName = `microsoft.web.webview2.${version}.nupkg`;

export async function bridgePackage(env, publicFeed) {
  const cache = env.NUGET_PACKAGES || join(homedir(), '.nuget', 'packages');
  const local = env.VOICE_WEBVIEW2_NUPKG ?? join(cache, 'microsoft.web.webview2', version, packageName);
  let bytes;
  if (env.VOICE_WEBVIEW2_NUPKG !== undefined || existsSync(local)) {
    if (!isAbsolute(local) || !/\.nupkg$/i.test(local)) throw new UserError('Set VOICE_WEBVIEW2_NUPKG to an absolute package path.');
    try {
      bytes = await readFile(local);
    } catch {
      throw new UserError(`Cannot read the local ${packageName}. Check VOICE_WEBVIEW2_NUPKG.`);
    }
  } else if (publicFeed) {
    console.log(`Downloading ${packageName} from nuget.org...`);
    const response = await fetch(`https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/${version}/${packageName}`,
      { signal: AbortSignal.timeout(60_000), redirect: 'error' });
    if (!response.ok) throw new UserError(`Cannot download ${packageName} from nuget.org.`);
    bytes = Buffer.from(await response.arrayBuffer());
  } else {
    throw new UserError(`Set VOICE_WEBVIEW2_NUPKG to the approved ${packageName} file, or allow the public download once with overlay.cmd --nuget-org.`);
  }
  if (hash('sha512', bytes, 'base64') !== sha512) throw new UserError('WebView2 package verification failed. Nothing installed.');
  return bytes;
}

async function installBridge() {
  const files = [...managed, 'WebView2Loader.dll'];
  if (files.every(file => existsSync(join(output, file)))) return;
  const temp = await mkdtemp(join(tmpdir(), 'kit-webview-'));
  try {
    const bytes = await bridgePackage(process.env, process.argv.includes('--nuget-org'));
    const archive = join(temp, 'webview.zip');
    await writeFile(archive, bytes);
    const members = [...managed.map(file => `lib/net462/${file}`), `runtimes/win-${process.arch}/native/WebView2Loader.dll`];
    await exec('tar.exe', ['-xf', archive, '-C', temp, ...members], { windowsHide: true });
    await mkdir(output, { recursive: true });
    for (const [i, file] of files.entries()) await copyFile(join(temp, members[i]), join(output, file));
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError('Cannot install WebView2. Check the package source and Windows tar.exe.');
  } finally {
    await rm(temp, { recursive: true, maxRetries: 3 });
  }
}

async function build(check) {
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  if (!existsSync(compiler) || !['x64', 'arm64'].includes(process.arch)) {
    throw new UserError('The overlay needs 64-bit Node.js and the .NET Framework compiler included in Windows 11.');
  }
  await installBridge();
  const sources = ['Overlay.cs', 'Microphone.cs', 'WindowStill.cs'];
  if (check) sources.push('Check.cs');
  const revision = hash('sha256', Buffer.concat(await Promise.all(sources.map(name => readFile(join(import.meta.dirname, name))))));
  const exe = join(output, `VoiceCompanion-${revision.slice(0, 12)}.exe`);
  if (!existsSync(exe)) {
    const speech = join(process.env.SystemRoot, 'Microsoft.NET', 'assembly', 'GAC_MSIL', 'System.Speech',
      'v4.0_4.0.0.0__31bf3856ad364e35', 'System.Speech.dll');
    try {
      await exec(compiler, ['/nologo', '/target:winexe', '/platform:anycpu', `/out:${exe}`,
        `/main:${check ? 'Check' : 'Overlay'}`, '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll',
        ...managed.map(file => `/r:${join(output, file)}`), ...(check ? [`/r:${speech}`] : []), ...sources],
      { cwd: import.meta.dirname, windowsHide: true });
    } catch (error) {
      throw new UserError(`Cannot build the desktop overlay. ${error.stdout?.trim() || 'Check .NET Framework access.'}`);
    }
  }
  return exe;
}

export async function runDesktop({ origin, authorization }, check = false) {
  const exe = await build(check);
  const profile = await mkdtemp(join(tmpdir(), 'kit-voice-webview-'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^VOICE_/i.test(key)));
  const args = [origin, profile];
  if (check && process.argv.includes('--isolated')) args.push('--isolated');
  const child = spawn(exe, args, { env, stdio: ['pipe', 'inherit', 'inherit'] });
  const stop = () => child.stdin.end();
  process.once('SIGINT', stop);
  try {
    child.stdin.on('error', stop);
    child.stdin.write(`${authorization}\n`, 'ascii');
    const [code] = await once(child, 'exit');
    if (code === 2) throw new UserError('Ctrl+Alt+Space is already registered. Quit the other instance or free that shortcut.');
    if (code === 3) throw new UserError('Windows session notifications are unavailable. Recording stays disabled.');
    if (code !== 0) throw new UserError('Overlay stopped unexpectedly. Check the Edge WebView2 runtime and restart.');
  } finally {
    process.off('SIGINT', stop);
    await rm(profile, { recursive: true, maxRetries: 8, retryDelay: 200 });
  }
}
