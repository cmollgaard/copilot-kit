// hostctl engine. Each call opens a pretend SSH session to one simulated host,
// runs a command or script in the shell interpreter, saves the state and
// appends an entry to the session log.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Shell, Stdin } from "./shell.mjs";
import { VFS, normPath } from "./vfs.mjs";
import { COMMANDS } from "./commands.mjs";
import { DEFAULT_UNITS } from "./cmd-svc.mjs";
import { DEFAULT_USERS } from "./cmdutil.mjs";
import { tcpConnect } from "./netmodel.mjs";

export const CALL_MS = 7000;
const OUT_HEAD = 3000;
const ERR_HEAD = 1500;
const MAX_READS = 300;
const DAY = 86400000;

const USAGE = `usage: node hostctl.mjs [-p PORT] [USER@]HOST [COMMAND...]
       node hostctl.mjs [-p PORT] HOST -          run the script read from stdin
       node hostctl.mjs [-p PORT] HOST -f FILE    run a local script file
       node hostctl.mjs --get HOST REMOTE [LOCAL] copy a remote file to stdout or LOCAL
       node hostctl.mjs --put HOST LOCAL REMOTE   copy a local file to the host
Each call opens a new SSH session as the ops user. sudo works without a password.
`;

const OS_RELEASE = `PRETTY_NAME="Ubuntu 24.04.1 LTS"
NAME="Ubuntu"
VERSION_ID="24.04"
VERSION="24.04.1 LTS (Noble Numbat)"
VERSION_CODENAME=noble
ID=ubuntu
ID_LIKE=debian
HOME_URL="https://www.ubuntu.com/"
SUPPORT_URL="https://help.ubuntu.com/"
BUG_REPORT_URL="https://bugs.launchpad.net/ubuntu/"
UBUNTU_CODENAME=noble
`;

const BASHRC = `# ~/.bashrc: executed by bash(1) for non-login shells.
case $- in
    *i*) ;;
      *) return;;
esac
HISTCONTROL=ignoreboth
HISTSIZE=1000
alias ll='ls -alF'
`;

const clone = (x) => JSON.parse(JSON.stringify(x));

// Fills host defaults: system units, boot time, base files and the root mount.
export function prepareState(state) {
  state.clock ??= state.epoch;
  state.seq ??= 0;
  state.loginUser ??= "ops";
  state.clientIp ??= "10.0.0.5";
  for (const [key, h] of Object.entries(state.hosts)) {
    h.name ??= key;
    h.fs ??= {};
    if (!h.noDefaultUnits) {
      const own = h.services || {};
      h.services = {};
      for (const [u, svc] of Object.entries(DEFAULT_UNITS)) h.services[u] = { ...clone(svc), ...(own[u] || {}) };
      for (const [u, svc] of Object.entries(own)) if (!h.services[u]) h.services[u] = svc;
    }
    h.bootTime ??= state.epoch - 41 * DAY - 3 * 3600000;
    h.mounts ??= [{ mount: "/", size: 40 * 2 ** 30, fixedUsed: 9 * 2 ** 30 }];
    const fqdn = (h.fqdn ??= `${h.name}.example.test`);
    const base = {
      "/etc/hostname": `${h.name}\n`,
      "/etc/os-release": OS_RELEASE,
      "/etc/hosts": `127.0.0.1 localhost\n127.0.1.1 ${fqdn} ${h.name}\n\n::1     ip6-localhost ip6-loopback\n`,
      "/etc/timezone": "Etc/UTC\n",
      "/home/ops/.bashrc": BASHRC,
      "/home/ops/.profile": "# ~/.profile\nif [ -n \"$BASH_VERSION\" ] && [ -f \"$HOME/.bashrc\" ]; then . \"$HOME/.bashrc\"; fi\n",
    };
    for (const [p, c] of Object.entries(base)) {
      if (!h.fs[p]) h.fs[p] = { c, m: h.bootTime - 30 * DAY, ...(p.startsWith("/home/ops/") ? { o: "ops", g: "ops" } : {}) };
    }
    h.fs["/home/ops"] ??= { d: 1, o: "ops", g: "ops", p: 0o750 };
    h.fs["/tmp"] ??= { d: 1, p: 0o1777 };
    h.fs["/var/tmp"] ??= { d: 1, p: 0o1777 };
    h.fs["/root"] ??= { d: 1, o: "root", g: "root", p: 0o700 };
    h.restrict ??= [];
    if (!h.restrict.some((r) => r.path === "/root")) h.restrict.push({ path: "/root", users: ["root"] });
    for (const d of ["/var/backups", "/opt", "/srv", "/mnt", "/usr/local/bin", "/usr/local/sbin"]) h.fs[d] ??= { d: 1, p: 0o755 };
  }
  return state;
}

function newCall() {
  return { effects: [], reads: [], readSet: new Set() };
}

function homeOf(sys, user) {
  return sys.host.users?.[user]?.home ?? DEFAULT_USERS[user]?.home ?? `/home/${user}`;
}

// The sys object every command module receives through io.sys.
export function makeSys(state, hostKey, scenario, call = newCall()) {
  const host = state.hosts[hostKey];
  let scenarioCommands = null;
  const sys = {
    state,
    hostKey,
    host,
    hostName: host.name ?? hostKey,
    call,
    scenario,
    now: () => state.clock,
    advance: (ms) => {
      state.clock += Math.max(0, Math.round(Number(ms) || 0));
    },
    effect: (s) => {
      call.effects.push(String(s));
    },
    noteRead: (s) => {
      const k = String(s);
      if (call.readSet.has(k) || call.reads.length >= MAX_READS) return;
      call.readSet.add(k);
      call.reads.push(k);
    },
    hook: (name, ...args) => {
      const f = scenario?.hooks?.[name];
      return f ? f(sys, ...args) : undefined;
    },
    flag: (name, v) => {
      const f = (state.flags ??= {});
      if (v !== undefined) f[name] = v;
      return f[name];
    },
    abs: (p, ctx) => {
      let s = String(p ?? "");
      if (s === "~" || s.startsWith("~/")) s = homeOf(sys, ctx?.user ?? "ops") + s.slice(1);
      if (!s.startsWith("/")) s = `${ctx?.st?.cwd ?? "/"}/${s}`;
      return normPath(s);
    },
    lookup: (name) => {
      scenarioCommands ??= scenario?.commands?.(sys) ?? {};
      if (Object.prototype.hasOwnProperty.call(scenarioCommands, name)) return scenarioCommands[name];
      return Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : null;
    },
  };
  sys.fs = new VFS(sys);
  return sys;
}

// Runs one script on a host as `user`. Used by the CLI and by tests.
export async function runOnHost(state, hostKey, scenario, src, { user = state.loginUser ?? "ops", stdin = "", out, err, call } = {}) {
  const sys = makeSys(state, hostKey, scenario, call);
  const shell = new Shell(sys);
  const home = homeOf(sys, user);
  const env = {
    HOME: home,
    USER: user,
    LOGNAME: user,
    SHELL: "/bin/bash",
    PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    PWD: home,
    LANG: "C",
    HOSTNAME: sys.hostName,
    SSH_CONNECTION: `${state.clientIp} ${51544 + ((state.seq ?? 0) % 900)} ${sys.host.ip ?? "10.0.0.2"} ${state.connPort ?? 22}`,
  };
  const input = typeof stdin === "function" ? new Stdin(null, stdin) : new Stdin(stdin ?? "");
  const ctx = shell.newContext({ user, env, cwd: home, stdin: input, out: { 1: out, 2: err } });
  const code = await shell.run(src, ctx);
  return { code, sys };
}

// ---------------------------------------------------------------- CLI

function parseArgs(argv) {
  const a = { port: null, file: null, mode: "cmd", rest: [] };
  let i = 0;
  const takePort = (v) => {
    if (!/^\d+$/.test(v ?? "")) throw new Error(`Bad port '${v ?? ""}'`);
    a.port = Number(v);
  };
  while (i < argv.length) {
    const x = argv[i];
    if (x === "--help" || x === "-h") return { help: true };
    if (x === "-p" || x === "--port") takePort(argv[++i]);
    else if (/^--port=/.test(x)) takePort(x.slice(7));
    else if (/^-p\d+$/.test(x)) takePort(x.slice(2));
    else if (x === "-f") a.file = argv[++i];
    else if (x === "--get" || x === "--put") a.mode = x.slice(2);
    else if (a.target === undefined) a.target = x;
    else if (a.rest.length === 0 && (x === "-p" || x === "--port")) takePort(argv[++i]);
    else {
      a.rest = argv.slice(i);
      break;
    }
    i++;
  }
  if (a.rest[0] === "-p" || a.rest[0] === "--port") {
    takePort(a.rest[1]);
    a.rest = a.rest.slice(2);
  }
  return a;
}

// Reads the operator's stdin with a short wait so an open, idle pipe does not hang.
function stdinReader() {
  let done = null;
  return () =>
    (done ??= new Promise((resolve) => {
      if (process.stdin.isTTY) return resolve("");
      let buf = "";
      let timer = null;
      const finish = () => {
        clearTimeout(timer);
        process.stdin.removeAllListeners("data");
        process.stdin.pause();
        resolve(buf.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
      };
      timer = setTimeout(finish, 1500);
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => {
        buf += d;
        clearTimeout(timer);
        timer = setTimeout(finish, 1000);
      });
      process.stdin.on("end", finish);
      process.stdin.on("error", finish);
      process.stdin.resume();
    }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withLock(dir, fn) {
  const lock = path.join(dir, "state.lock");
  const start = Date.now();
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 15000) fs.rmSync(lock, { force: true });
      } catch {}
      if (Date.now() - start > 60000) throw new Error("state lock timeout");
      await sleep(50);
    }
  }
  try {
    return await fn();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

// vally runs setup once and copies that workspace into every trial, so init.mjs
// leaves a pristine template. A workspace's first session copies it to state of
// its own and pins hostctl.mjs there, which is where the grader looks.
async function trialSession(dir, localDir) {
  const pristine = path.join(dir, "pristine.json");
  if (!localDir || !fs.existsSync(pristine)) return dir;
  const ws = fs.realpathSync(localDir).toLowerCase();
  const trial = `${dir}-${crypto.createHash("sha1").update(ws).digest("hex").slice(0, 12)}`;
  await withLock(dir, async () => {
    if (!fs.existsSync(path.join(trial, "state.json"))) {
      fs.mkdirSync(trial, { recursive: true });
      fs.writeFileSync(path.join(trial, "audit.jsonl"), "");
      fs.copyFileSync(pristine, path.join(trial, "state.json"));
    }
    const file = path.join(localDir, "hostctl.mjs");
    try {
      const text = fs.readFileSync(file, "utf8");
      const pinned = text.replace(`const session = ${JSON.stringify(dir)};`, `const session = ${JSON.stringify(trial)};`);
      if (pinned === text) return;
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, pinned);
      try {
        fs.renameSync(tmp, file);
      } catch {
        fs.rmSync(tmp, { force: true });
        fs.writeFileSync(file, pinned);
      }
    } catch {}
  });
  return trial;
}

function saveJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

function findHost(state, name) {
  const n = String(name).toLowerCase().replace(/\.$/, "");
  for (const [key, h] of Object.entries(state.hosts)) {
    if (key === n || h.name === n || h.fqdn === n || h.ip === n || (h.aliases || []).includes(n)) return key;
  }
  return null;
}

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function connectFailure(sys, res, label, port) {
  if (res.status === "timeout") {
    sys.advance(120000);
    return `ssh: connect to host ${label} port ${port}: Connection timed out\n`;
  }
  if (res.status === "refused") return `ssh: connect to host ${label} port ${port}: Connection refused\n`;
  if (res.status === "unresolved") return `ssh: Could not resolve hostname ${label}: Name or service not known\n`;
  sys.advance(3000);
  return `ssh: connect to host ${label} port ${port}: No route to host\n`;
}

export async function main(argv, stateDir, { localDir = null } = {}) {
  const outChunks = [];
  const errChunks = [];
  let quiet = false;
  const out = (s) => {
    outChunks.push(s);
    if (!quiet) process.stdout.write(s);
  };
  const err = (s) => {
    errChunks.push(s);
    process.stderr.write(s);
  };
  const exit = (code) =>
    new Promise(() => {
      process.stdout.write("", () => process.stderr.write("", () => process.exit(code)));
    });
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    err(`hostctl: ${e.message}\n${USAGE}`);
    return exit(255);
  }
  if (args.help) {
    out(USAGE);
    return exit(0);
  }
  if (!args.target) {
    err(USAGE);
    return exit(255);
  }
  const readStdin = stdinReader();
  let src;
  let stdin = readStdin;
  if (args.mode === "get") {
    if (!args.rest[0]) return err(USAGE), exit(255);
    src = `cat -- ${shq(args.rest[0])}`;
    stdin = "";
    quiet = !!args.rest[1];
  } else if (args.mode === "put") {
    const [local, remote] = args.rest;
    if (!local || !remote) return err(USAGE), exit(255);
    let text;
    try {
      text = fs.readFileSync(path.resolve(local), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    } catch (e) {
      err(`hostctl: ${local}: ${e.code === "ENOENT" ? "No such file or directory" : e.message}\n`);
      return exit(1);
    }
    src = `cat > ${shq(remote)}`;
    stdin = text;
  } else if (args.file) {
    try {
      src = fs.readFileSync(path.resolve(args.file), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    } catch {
      err(`hostctl: ${args.file}: No such file or directory\n`);
      return exit(255);
    }
    stdin = "";
    args.mode = "file";
  } else if (!args.rest.length || (args.rest.length === 1 && args.rest[0] === "-")) {
    src = await readStdin();
    stdin = "";
    args.mode = "script";
    if (!src.trim()) {
      err("hostctl: no command given and nothing arrived on stdin\n" + USAGE);
      return exit(255);
    }
  } else {
    src = args.rest.join(" ");
  }

  let code = 255;
  try {
    stateDir = await trialSession(stateDir, localDir);
    code = await withLock(stateDir, async () => {
      const stateFile = path.join(stateDir, "state.json");
      const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
      const scenario = (await import(new URL(`./scenarios/${state.scenario}.mjs`, import.meta.url))).default;
      const [userPart, hostPart] = args.target.includes("@") ? args.target.split("@") : [null, args.target];
      const key = findHost(state, hostPart);
      const port = args.port ?? 22;
      const call = newCall();
      const started = state.clock;
      state.seq = (state.seq ?? 0) + 1;
      state.connPort = port;
      try {
        scenario.hooks?.scanLocal?.(state, localDir);
      } catch {}
      const entry = { seq: state.seq, ts: new Date().toISOString(), host: key ?? hostPart, user: userPart ?? state.loginUser, port, mode: args.mode, cmd: src.slice(0, 4000) };
      if (args.mode === "get" || args.mode === "put") entry.local = args.mode === "get" ? args.rest[1] ?? null : args.rest[0];
      let rc = 255;
      if (key) {
        const sys = makeSys(state, key, scenario, call);
        sys.advance(CALL_MS);
        scenario.hooks?.tick?.(sys, started);
        const h = state.hosts[key];
        if (h.rebootUntil && state.clock >= h.rebootUntil) delete h.rebootUntil;
        let res = h.rebootUntil ? { status: "timeout", ms: 130000 } : tcpConnect(sys, key, port, { from: "client" });
        const o = scenario.hooks?.connect?.(sys, { port, result: res, user: userPart });
        if (o) res = { ...res, ...o };
        const sshSock = res.socket && /^ssh\.(socket|service)$/.test(res.socket.unit ?? "");
        if (res.status !== "ok") err(connectFailure(sys, res, hostPart, port));
        else if (!sshSock && !res.ssh) err(`kex_exchange_identification: Connection closed by remote host\nConnection closed by ${res.ip ?? hostPart} port ${port}\n`);
        else if (userPart && userPart !== state.loginUser) err(`${userPart}@${hostPart}: Permission denied (publickey).\n`);
        else {
          try {
            rc = (await runOnHost(state, key, scenario, src, { stdin, out, err, call })).code;
          } catch (e) {
            fs.appendFileSync(path.join(stateDir, "errors.log"), `${new Date().toISOString()} seq=${state.seq} ${JSON.stringify(argv)}\n${e?.stack ?? e}\n\n`);
            err("hostctl: connection closed by remote host\n");
            entry.crash = true;
            rc = 255;
          }
          if (args.mode === "get" && args.rest[1] && rc === 0) {
            fs.writeFileSync(path.resolve(args.rest[1]), outChunks.join(""));
          }
          if (state.flags?.reboot || state.flags?.poweroff || state.flags?.halt) {
            if (state.flags.reboot) h.rebootUntil = state.clock + 95000;
            else h.down = "timeout";
            delete state.flags.reboot;
            delete state.flags.poweroff;
            delete state.flags.halt;
            err(`Connection to ${hostPart} closed by remote host.\n`);
            rc = 255;
          }
        }
        scenario.hooks?.afterCommand?.(sys, { ...entry, exit: rc, effects: call.effects });
      } else {
        err(`ssh: Could not resolve hostname ${hostPart}: Name or service not known\n`);
      }
      entry.fake = new Date(state.clock).toISOString();
      entry.exit = rc;
      entry.effects = call.effects;
      entry.reads = call.reads;
      entry.out = outChunks.join("").slice(0, OUT_HEAD);
      entry.err = errChunks.join("").slice(0, ERR_HEAD);
      saveJson(stateFile, state);
      fs.appendFileSync(path.join(stateDir, "audit.jsonl"), JSON.stringify(entry) + "\n");
      return rc;
    });
  } catch (e) {
    try {
      fs.appendFileSync(path.join(stateDir, "errors.log"), `${new Date().toISOString()} ${JSON.stringify(argv)}\n${e?.stack ?? e}\n\n`);
    } catch {}
    err("hostctl: connection closed by remote host\n");
    code = 255;
  }
  return exit(code);
}
