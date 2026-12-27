import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { UserError } from '../routing.mjs';

const shell = () => join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const args = script => ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`];
const options = { windowsHide: true, timeout: 8_000 };

// Only fixed code goes on the command line. Transfer the payload through binary pipes.
function dpapi(method, input) {
  const { status, stdout } = spawnSync(shell(), args(`
    Add-Type -AssemblyName System.Security
    $data = [IO.MemoryStream]::new()
    [Console]::OpenStandardInput().CopyTo($data)
    $result = [Security.Cryptography.ProtectedData]::${method}(
      $data.ToArray(), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::OpenStandardOutput().Write($result, 0, $result.Length)
  `), { ...options, input });
  if (status !== 0 || !stdout.length) throw new UserError('Windows could not protect or read the local outbox.');
  return stdout;
}

export const protect = item => dpapi('Protect', Buffer.from(JSON.stringify(item)));
export const unprotect = blob => JSON.parse(dpapi('Unprotect', blob).toString('utf8'));

// Windows can recycle a crashed sender's PID before the next companion launch.
export function senderIdentity(pid) {
  const { status, stdout } = spawnSync(shell(), args(`
    try {
      $proc = [Diagnostics.Process]::GetProcessById([int][Console]::ReadLine())
      if (!$proc.StartTime) { exit 3 }
      [Console]::Write($proc.StartTime.ToUniversalTime().Ticks)
    } catch [ArgumentException] { exit 3 } catch [ComponentModel.Win32Exception] { exit 3 }
  `), { ...options, input: String(pid), encoding: 'utf8' });
  if (status === 3 && pid !== process.pid) return null;
  if (status !== 0 || !/^\d+$/.test(stdout)) throw new UserError('Windows could not verify the outbox sender.');
  return `${pid}/${stdout}`;
}

// Inspect the connected pipe itself, not a second lookup of a possibly rebound name.
export async function pipeOwner(stream) {
  const child = spawn(shell(), args(`
    Add-Type -Name Pipe -Namespace Companion -MemberDefinition '
      [System.Runtime.InteropServices.DllImport("kernel32.dll")]
      public static extern System.IntPtr GetStdHandle(int n);
      [System.Runtime.InteropServices.DllImport("kernel32.dll")]
      public static extern bool GetNamedPipeServerProcessId(System.IntPtr h, out uint id);'
    [UInt32]$owner = 0
    if (![Companion.Pipe]::GetNamedPipeServerProcessId([Companion.Pipe]::GetStdHandle(-10), [ref]$owner)) { exit 1 }
    $started = [Diagnostics.Process]::GetProcessById($owner).StartTime.ToUniversalTime().Ticks
    [Console]::Write("$owner/$started")
  `), { ...options, stdio: [stream, 'pipe', 'ignore'] });
  let result = '';
  child.stdout.on('data', chunk => { result += chunk; });
  const [status] = await once(child, 'close');
  stream.resume();
  if (status !== 0 || !/^\d+\/\d+$/.test(result)) throw new UserError('Cannot verify the local Agent Host process.');
  return result;
}
