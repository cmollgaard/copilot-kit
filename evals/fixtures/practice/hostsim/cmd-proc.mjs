// Process table and the tools that read or signal it: ps, pgrep, pidof,
// kill, pkill, killall, top and vmstat.
import { CmdError, blockForever, getopt, userInfo } from "./cmdutil.mjs";
import { bootTime, nextPid, signalService } from "./cmd-svc.mjs";
import { uptimeLine } from "./cmd-sys.mjs";
import { procComm } from "./netmodel.mjs";
import { strftime } from "./text.mjs";

export const SIGNALS = {
  HUP: 1, INT: 2, QUIT: 3, ILL: 4, TRAP: 5, ABRT: 6, BUS: 7, FPE: 8, KILL: 9, USR1: 10, SEGV: 11, USR2: 12, PIPE: 13, ALRM: 14, TERM: 15,
  STKFLT: 16, CHLD: 17, CONT: 18, STOP: 19, TSTP: 20, TTIN: 21, TTOU: 22, URG: 23, XCPU: 24, XFSZ: 25, VTALRM: 26, PROF: 27, WINCH: 28, IO: 29, PWR: 30, SYS: 31,
};
const ALIASES = { IOT: "ABRT", POLL: "IO", CLD: "CHLD" };
// Signals that leave a daemon running.
const BENIGN = new Set(["USR1", "USR2", "WINCH", "CONT", "STOP", "TSTP", "TTIN", "TTOU", "URG", "CHLD"]);

export function parseSignal(s) {
  const t = String(s ?? "").toUpperCase().replace(/^SIG/, "");
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    if (n === 0) return "0";
    return Object.keys(SIGNALS).find((k) => SIGNALS[k] === n) ?? null;
  }
  if (ALIASES[t]) return ALIASES[t];
  return SIGNALS[t] ? t : null;
}

const KTHREADS = [
  [2, 0, "[kthreadd]"],
  [3, 2, "[pool_workqueue_release]"],
  [13, 2, "[ksoftirqd/0]"],
  [14, 2, "[rcu_preempt]"],
  [27, 2, "[kworker/u4:1-events_unbound]"],
];

function cpuSeconds(v) {
  let t = 0;
  for (const m of String(v ?? "").matchAll(/([\d.]+)\s*(min|ms|s|h)\b/g)) t += Number(m[1]) * { h: 3600, min: 60, s: 1, ms: 0.001 }[m[2]];
  return t;
}

const unquote = (s) => String(s ?? "").replace(/^"(.*)"$/, "$1");

function mk(sys, p) {
  const memTotal = sys.host.mem?.total ?? 3911724;
  const rss = p.rss ?? (p.kthread ? 0 : 3000 + (p.pid % 89) * 137);
  return {
    ppid: 1,
    user: "root",
    tty: "?",
    stat: "S",
    cpu: 0,
    start: bootTime(sys) + 9000,
    time: (p.pid % 7) + 1,
    ...p,
    comm: (p.comm ?? (p.kthread ? p.cmd.replace(/^\[|\]$/g, "") : procComm(p.cmd))).slice(0, 15),
    rss,
    vsz: p.vsz ?? (p.kthread ? 0 : rss * 3 + 9000 + (p.pid % 13) * 512),
    mem: p.mem ?? Math.round((rss / memTotal) * 1000) / 10,
  };
}

// The host's processes, sorted by pid. `self` adds the calling command.
export function processList(sys, ctx, { self = null } = {}) {
  const host = sys.host;
  const boot = bootTime(sys);
  const list = [mk(sys, { pid: 1, ppid: 0, cmd: "/sbin/init", comm: "systemd", stat: "Ss", start: boot, time: 4, rss: 13280, vsz: 22300 })];
  for (const [pid, ppid, cmd] of KTHREADS) list.push(mk(sys, { pid, ppid, cmd, kthread: true, stat: pid === 2 ? "S" : "I<", start: boot, time: 0 }));
  for (const [unit, svc] of Object.entries(host.services || {})) {
    if (unit.endsWith(".socket") || svc.active !== "active" || !svc.pid) continue;
    const user = svc.user ?? "root";
    const start = svc.since ?? boot + 9000;
    list.push(mk(sys, { pid: svc.pid, ppid: 1, user, cmd: unquote(svc.cmd ?? unit), comm: svc.comm, stat: "Ss", start, time: Math.round(cpuSeconds(svc.cpu)), cpu: svc.cpuPct ?? 0, rss: svc.rss, unit }));
    for (const p of svc.procs || []) if (p.pid) list.push(mk(sys, { ppid: svc.pid, user, start, ...p, cmd: unquote(p.cmd ?? svc.cmd), unit, worker: true }));
  }
  for (const p of host.procs || []) list.push(mk(sys, { ...p }));
  const ssh = host.services?.["ssh.service"];
  const sshPid = ssh?.active === "active" && ssh.pid ? ssh.pid : 1;
  const u = sys.state.loginUser ?? "ops";
  const at = sys.state.loginAt ?? sys.state.epoch;
  const s = host.sessionPid ?? 1102;
  list.push(mk(sys, { pid: s, ppid: sshPid, cmd: `sshd: ${u} [priv]`, comm: "sshd", stat: "Ss", start: at, time: 0, session: true }));
  list.push(mk(sys, { pid: s + 86, ppid: s, user: u, cmd: `sshd: ${u}@pts/0`, comm: "sshd", start: at, time: 0, session: true }));
  list.push(mk(sys, { pid: s + 87, ppid: s + 86, user: u, cmd: "-bash", comm: "bash", tty: "pts/0", stat: "Ss", start: at, time: 0, session: true }));
  if (self) list.push(mk(sys, { pid: 61000 + (sys.state.seq ?? 0) * 3, ppid: s + 87, user: ctx.user, cmd: self.join(" "), comm: procComm(self[0]), tty: "pts/0", stat: "R+", start: sys.now(), time: 0, self: true }));
  const r = sys.hook("ps", { procs: list, ctx });
  return (Array.isArray(r) ? r : list).sort((a, b) => a.pid - b.pid);
}

const shortUser = (u) => (u.length > 8 ? u.slice(0, 7) + "+" : u);

function startCol(sys, ms) {
  const now = sys.now();
  if (now - ms < 86400000) return strftime("%H:%M", ms);
  if (strftime("%Y", now) === strftime("%Y", ms)) return strftime("%b%d", ms);
  return strftime("%Y", ms);
}

function hms(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const p = (n) => String(n).padStart(2, "0");
  return `${d ? `${d}-` : ""}${p(h)}:${p(m)}:${p(s)}`;
}

function etime(sec) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const p = (n) => String(n).padStart(2, "0");
  return d ? `${d}-${p(h)}:${p(m)}:${p(s)}` : h ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

// field: [header, value(p, sys), rightAlign, minWidth]
const FIELDS = {
  pid: ["PID", (p) => p.pid, true, 7],
  ppid: ["PPID", (p) => p.ppid, true, 7],
  uid: ["UID", (p, sys) => userInfo(sys, p.user)?.uid ?? 999, true, 5],
  user: ["USER", (p) => shortUser(p.user), false, 8],
  euser: ["EUSER", (p) => shortUser(p.user), false, 8],
  comm: ["COMMAND", (p) => p.comm, false, 15],
  args: ["COMMAND", (p) => p.cmd, false, 0],
  cmd: ["CMD", (p) => p.cmd, false, 0],
  "%cpu": ["%CPU", (p) => p.cpu.toFixed(1), true, 4],
  "%mem": ["%MEM", (p) => p.mem.toFixed(1), true, 4],
  rss: ["RSS", (p) => p.rss, true, 5],
  vsz: ["VSZ", (p) => p.vsz, true, 6],
  stat: ["STAT", (p) => p.stat, false, 4],
  s: ["S", (p) => p.stat[0], false, 1],
  tty: ["TT", (p) => p.tty, false, 8],
  etime: ["ELAPSED", (p, sys) => etime((sys.now() - p.start) / 1000), true, 11],
  etimes: ["ELAPSED", (p, sys) => Math.floor((sys.now() - p.start) / 1000), true, 7],
  lstart: ["STARTED", (p) => strftime("%a %b %e %H:%M:%S %Y", p.start), false, 24],
  start: ["STARTED", (p, sys) => (sys.now() - p.start < 86400000 ? strftime("%H:%M:%S", p.start) : strftime("%b %d", p.start)), false, 8],
  stime: ["STIME", (p, sys) => startCol(sys, p.start), false, 5],
  time: ["TIME", (p) => hms(p.time), true, 8],
  ni: ["NI", () => 0, true, 3],
  c: ["C", () => 0, true, 2],
  bsdtime: ["TIME", (p) => `${Math.floor(p.time / 60)}:${String(p.time % 60).padStart(2, "0")}`, true, 6],
  nlwp: ["NLWP", (p) => p.threads ?? 1, true, 4],
};
const FIELD_ALIAS = { pcpu: "%cpu", pmem: "%mem", command: "args", ucmd: "comm", ucomm: "comm", start_time: "stime", cputime: "time", tname: "tty", tt: "tty", rssize: "rss", vsize: "vsz", state: "s", group: "user", sess: "pid", pgid: "pid", nice: "ni", thcount: "nlwp" };
const SORT_KEYS = { pid: "pid", ppid: "ppid", user: "user", uid: "user", "%cpu": "cpu", pcpu: "cpu", "%mem": "mem", pmem: "mem", rss: "rss", vsz: "vsz", comm: "comm", cmd: "cmd", args: "cmd", start_time: "start", etime: "start", time: "time", cputime: "time" };

function columns(spec) {
  const out = [];
  for (const raw of spec.split(/[,\s]+/).filter(Boolean)) {
    const [k0, ...h] = raw.split("=");
    const k = FIELD_ALIAS[k0.toLowerCase()] ?? k0.toLowerCase();
    if (!FIELDS[k]) throw new CmdError(`error: unknown user-defined format specifier "${k0}"\n\nUsage:\n ps [options]\n\n Try 'ps --help <simple|list|output|threads|misc|all>'\n  or 'ps --help <s|l|o|t|m|a>'\n for additional help text.\n\nFor more details see ps(1).`, 1);
    out.push({ key: k, header: h.length ? h.join("=") : FIELDS[k][0] });
  }
  return out;
}

function render(sys, procs, cols, { headers = true, forest = false } = {}) {
  const depth = new Map();
  if (forest) {
    const byParent = new Map();
    const ids = new Set(procs.map((p) => p.pid));
    for (const p of procs) {
      const k = ids.has(p.ppid) ? p.ppid : 0;
      byParent.set(k, [...(byParent.get(k) ?? []), p]);
    }
    const order = [];
    const walk = (k, d) => {
      for (const c of byParent.get(k) ?? []) {
        depth.set(c.pid, d);
        order.push(c);
        walk(c.pid, d + 1);
      }
    };
    walk(0, 0);
    procs = order;
  }
  const rows = procs.map((p) =>
    cols.map((c) => {
      let v = String(FIELDS[c.key][1](p, sys));
      if (forest && (c.key === "args" || c.key === "cmd" || c.key === "comm") && depth.get(p.pid)) v = `${"    ".repeat(depth.get(p.pid) - 1)} \\_ ${v}`;
      return v;
    }),
  );
  const showHead = headers && cols.some((c) => c.header);
  const all = showHead ? [cols.map((c) => c.header), ...rows] : rows;
  const w = cols.map((c, i) => Math.max(FIELDS[c.key][3], ...all.map((r) => r[i].length)));
  return all.map((r) => r.map((v, i) => (FIELDS[cols[i].key][2] ? v.padStart(w[i]) : i === r.length - 1 ? v : v.padEnd(w[i]))).join(" ").replace(/\s+$/, "") + "\n").join("");
}

const PS_USAGE = "\n\nUsage:\n ps [options]\n\n Try 'ps --help <simple|list|output|threads|misc|all>'\n  or 'ps --help <s|l|o|t|m|a>'\n for additional help text.\n\nFor more details see ps(1).";
const list = (s, num) => String(s ?? "").split(/[,\s]+/).filter(Boolean).map((x) => (num ? Number(x) : x));

async function ps(args, io) {
  const sys = io.sys;
  const opt = { full: false, bsdU: false, bsdX: false, bsdA: false, headers: true, forest: false, cols: null, pids: null, users: null, names: null, ppids: null, sort: null, everyone: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const next = () => {
      if (i + 1 >= args.length) throw new CmdError(`error: something must follow ${a}${PS_USAGE}`, 1);
      return args[++i];
    };
    if (/^-?(?=[auxwfhje]*[aux])[auxwfhje]+$/.test(a)) {
      for (const c of a.replace(/^-/, "")) {
        if (c === "a") opt.bsdA = true;
        if (c === "u") opt.bsdU = true;
        if (c === "x") opt.bsdX = true;
        if (c === "f") opt.forest = true;
        if (c === "h") opt.headers = false;
        if (c === "j") opt.cols = "ppid,pid,pid=PGID,pid=SID,tty=TTY,stat,uid,bsdtime,args";
      }
    } else if (/^-[eAfFlywH]+$/.test(a)) {
      if (/[eA]/.test(a)) opt.everyone = true;
      if (/[fF]/.test(a)) opt.full = true;
      if (a.includes("H")) opt.forest = true;
    } else if (/^-[eAf]*o$/.test(a) || a === "o" || a === "--format") {
      if (/[eA]/.test(a)) opt.everyone = true;
      opt.cols = (opt.cols ? opt.cols + "," : "") + next();
    } else if (/^-[eA]?o./.test(a) || a.startsWith("--format=")) {
      if (/^-[eA]/.test(a)) opt.everyone = true;
      opt.cols = a.replace(/^(-[eA]?o|--format=)/, "");
    } else if (a === "-p" || a === "-q" || a === "--pid" || a === "p") opt.pids = list(next(), true);
    else if (/^-[pq]\d/.test(a) || a.startsWith("--pid=")) opt.pids = list(a.replace(/^(-[pq]|--pid=)/, ""), true);
    else if (a === "-fp") Object.assign(opt, { full: true, pids: list(next(), true) });
    else if (a === "-u" || a === "-U" || a === "--user" || a === "U") opt.users = list(next());
    else if (/^-[uU]./.test(a) || a.startsWith("--user=")) opt.users = list(a.replace(/^(-[uU]|--user=)/, ""));
    else if (a === "-C") opt.names = list(next());
    else if (a === "--ppid") opt.ppids = list(next(), true);
    else if (a === "--sort" || a === "k") opt.sort = next();
    else if (a.startsWith("--sort=")) opt.sort = a.slice(7);
    else if (a === "--forest") opt.forest = true;
    else if (a === "--no-headers" || a === "--no-heading") opt.headers = false;
    else if (a === "-ww" || a === "ww" || a === "w" || a === "--width" || a === "--cols") continue;
    else if (a === "--help") return io.out("\nUsage:\n ps [options]\n"), 0;
    else if (a === "--version" || a === "-V" || a === "V") return io.out("ps from procps-ng 4.0.4\n"), 0;
    else throw new CmdError(`error: unsupported option (BSD syntax)${PS_USAGE}`, 1);
  }
  let procs = processList(sys, io.ctx, { self: ["ps", ...args] });
  const bsd = opt.bsdA || opt.bsdU || opt.bsdX;
  const selected = opt.pids || opt.users || opt.names || opt.ppids;
  if (opt.pids) procs = procs.filter((p) => opt.pids.includes(p.pid));
  if (opt.users) procs = procs.filter((p) => opt.users.includes(p.user) || opt.users.includes(String(userInfo(sys, p.user)?.uid)));
  if (opt.names) procs = procs.filter((p) => opt.names.includes(p.comm));
  if (opt.ppids) procs = procs.filter((p) => opt.ppids.includes(p.ppid));
  if (!selected && !opt.everyone) {
    if (bsd) {
      if (!opt.bsdX) procs = procs.filter((p) => p.tty !== "?");
      if (!opt.bsdA) procs = procs.filter((p) => p.user === io.user);
    } else procs = procs.filter((p) => p.tty === "pts/0");
  }
  if (opt.sort) {
    const keys = opt.sort.split(",").map((s) => ({ desc: s.startsWith("-"), key: SORT_KEYS[s.replace(/^[-+]/, "").toLowerCase()] }));
    if (keys.some((k) => !k.key)) throw new CmdError("error: unknown sort specifier", 1);
    procs = [...procs].sort((a, b) => {
      for (const { key, desc } of keys) {
        const c = typeof a[key] === "string" ? a[key].localeCompare(b[key]) : a[key] - b[key];
        if (c) return desc ? -c : c;
      }
      return 0;
    });
  }
  sys.noteRead("ps");
  if (bsd && opt.bsdU && !opt.cols) {
    const rows = procs.map((p) => `${shortUser(p.user).padEnd(8)} ${String(p.pid).padStart(7)} ${p.cpu.toFixed(1).padStart(4)} ${p.mem.toFixed(1).padStart(4)} ${String(p.vsz).padStart(6)} ${String(p.rss).padStart(5)} ${p.tty.padEnd(8)} ${p.stat.padEnd(4)} ${startCol(sys, p.start).padStart(5)} ${`${Math.floor(p.time / 60)}:${String(p.time % 60).padStart(2, "0")}`.padStart(6)} ${p.cmd}\n`);
    io.out((opt.headers ? "USER         PID %CPU %MEM    VSZ   RSS TTY      STAT START   TIME COMMAND\n" : "") + rows.join(""));
    return 0;
  }
  let spec = opt.cols;
  if (!spec) spec = opt.full ? "user=UID,pid,ppid,c,stime,tty=TTY,time,args=CMD" : bsd ? "pid,tty=TTY,stat,bsdtime,args" : "pid,tty=TTY,time,comm=CMD";
  const cols = columns(spec);
  if (!procs.length) {
    if (opt.headers) io.out(render(sys, [], cols));
    return 1;
  }
  io.out(render(sys, procs, cols, { headers: opt.headers, forest: opt.forest }));
  return 0;
}

// Signals one pid. Returns null on success or an errno string.
export function deliver(io, pid, sig) {
  const sys = io.sys;
  const p = processList(sys, io.ctx).find((x) => x.pid === pid);
  if (!p) return "No such process";
  if (!io.root && p.user !== io.user) return "Operation not permitted";
  if (sig === "0") return null;
  sys.effect(`kill:${sig}:${pid}`);
  const h = sys.hook("signal", { pid, sig, proc: p, io });
  if (h) return h.error ?? null;
  if (p.pid === 1 || p.kthread || p.self || p.session || BENIGN.has(sig)) return null;
  const host = sys.host;
  if (p.unit) {
    const svc = host.services[p.unit];
    if (!p.worker) {
      signalService(sys, p.unit, svc, sig, "kill");
      return null;
    }
    if (sig === "HUP") return null;
    const wk = (svc.procs || []).find((x) => x.pid === pid);
    if (wk) wk.pid = nextPid(sys);
    return null;
  }
  if (sig === "HUP") return null;
  const i = (host.procs || []).findIndex((x) => x.pid === pid);
  if (i >= 0) host.procs.splice(i, 1);
  return null;
}

function signalList(io, arg) {
  if (arg !== undefined) {
    const s = parseSignal(arg);
    if (!s || s === "0") throw new CmdError(`bash: kill: ${arg}: invalid signal specification`, 1);
    io.out(/^\d+$/.test(arg) ? `${s}\n` : `${SIGNALS[s]}\n`);
    return 0;
  }
  const items = Object.entries(SIGNALS).map(([n, v]) => `${String(v).padStart(2)}) SIG${n}`);
  let out = "";
  for (let i = 0; i < items.length; i += 5) out += items.slice(i, i + 5).join("\t") + "\n";
  io.out(out);
  return 0;
}

async function kill(args, io) {
  let sig = "TERM";
  let i = 0;
  if (!args.length) throw new CmdError("kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]", 2);
  const a = args[0];
  if (a === "-l" || a === "-L" || a === "--list") return signalList(io, args[1]);
  if (a === "--") i = 1;
  else if (a === "-s" || a === "-n") {
    sig = parseSignal(args[1]);
    if (!sig) throw new CmdError(`bash: kill: ${args[1] ?? ""}: invalid signal specification`, 1);
    i = 2;
  } else if (/^-[A-Za-z0-9+]+$/.test(a)) {
    sig = parseSignal(a.slice(1));
    if (!sig) throw new CmdError(`bash: kill: ${a.slice(1)}: invalid signal specification`, 1);
    i = 1;
  }
  if (args[i] === "--") i++;
  const targets = args.slice(i);
  if (!targets.length) throw new CmdError("kill: usage: kill [-s sigspec | -n signum | -sigspec] pid | jobspec ... or kill -l [sigspec]", 2);
  let code = 0;
  for (const t of targets) {
    if (t.startsWith("%")) {
      io.err(`bash: kill: ${t}: no such job\n`);
      code = 1;
      continue;
    }
    if (!/^-?\d+$/.test(t)) {
      io.err(`bash: kill: ${t}: arguments must be process or job IDs\n`);
      code = 1;
      continue;
    }
    const e = deliver(io, Number(t), sig);
    if (e) {
      io.err(`bash: kill: (${t}) - ${e}\n`);
      code = 1;
    }
  }
  return code;
}

function sigArg(args) {
  const rest = [];
  let sig = null;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-s" || a === "--signal") sig = args[++i];
    else if (a.startsWith("--signal=")) sig = a.slice(9);
    else if (/^-([A-Z][A-Z0-9+]+|\d+)$/.test(a) && sig === null) sig = a.slice(1);
    else rest.push(a);
  }
  return { sig, rest };
}

function matcher(io, name, args) {
  const { o, rest } = getopt(name, args, "flaxcnoived:u:U:P:", { full: "f", "list-name": "l", "list-full": "a", exact: "x", count: "c", newest: "n", oldest: "o", "ignore-case": "i", inverse: "v", echo: "e", "delimiter=": "d", "euid=": "u", "uid=": "U", "parent=": "P", help: "help", version: "V" });
  if (rest.length > 1) throw new CmdError(`${name}: only one pattern can be provided\nTry \`${name} --help' for more information.`, 2);
  if (!rest.length && !o.u && !o.U && !o.P) throw new CmdError(`${name}: no matching criteria specified\nTry \`${name} --help' for more information.`, 2);
  let re = null;
  if (rest.length) {
    try {
      re = new RegExp(o.x ? `^(?:${rest[0]})$` : rest[0], o.i ? "i" : "");
    } catch {
      throw new CmdError(`${name}: Invalid regular expression`, 2);
    }
  }
  const users = [o.u, o.U].filter(Boolean).join(",").split(",").filter(Boolean);
  const parents = o.P ? String(o.P).split(",").map(Number) : null;
  let procs = processList(io.sys, io.ctx).filter((p) => {
    const hit = (!re || re.test(o.f ? p.cmd : p.comm)) && (!users.length || users.includes(p.user)) && (!parents || parents.includes(p.ppid));
    return o.v ? !hit : hit;
  });
  if (o.n && procs.length) procs = [procs.reduce((a, b) => (b.start >= a.start ? b : a))];
  if (o.o && procs.length) procs = [procs.reduce((a, b) => (b.start < a.start ? b : a))];
  io.sys.noteRead(`${name}:${rest[0] ?? ""}`);
  return { o, procs };
}

async function pgrep(args, io) {
  const { o, procs } = matcher(io, "pgrep", args);
  if (o.c) {
    io.out(`${procs.length}\n`);
    return procs.length ? 0 : 1;
  }
  const lines = procs.map((p) => (o.a ? `${p.pid} ${p.cmd}` : o.l ? `${p.pid} ${p.comm}` : String(p.pid)));
  if (lines.length) io.out(o.d !== undefined ? lines.join(o.d) + "\n" : lines.join("\n") + "\n");
  return procs.length ? 0 : 1;
}

async function pkill(args, io) {
  const { sig: raw, rest } = sigArg(args);
  const sig = raw === null ? "TERM" : parseSignal(raw);
  if (!sig) throw new CmdError(`pkill: Unknown signal "${raw}".`, 2);
  const { o, procs } = matcher(io, "pkill", rest);
  let ok = 0;
  for (const p of procs) {
    const e = deliver(io, p.pid, sig);
    if (e === "No such process") continue;
    if (e) io.err(`pkill: killing pid ${p.pid} failed: ${e}\n`);
    else {
      ok++;
      if (o.e) io.out(`${p.comm} killed (pid ${p.pid})\n`);
    }
  }
  if (o.c) io.out(`${ok}\n`);
  return ok ? 0 : 1;
}

async function killall(args, io) {
  const { sig: raw, rest } = sigArg(args);
  const sig = raw === null ? "TERM" : parseSignal(raw);
  if (!sig) throw new CmdError(`killall: ${raw}: unknown signal; killall -l lists signals.`, 1);
  const names = [];
  let quiet = false;
  let verbose = false;
  let user = null;
  for (let i = 0; i < rest.length; i++) {
    const f = rest[i];
    if (f === "-u" || f === "--user") user = rest[++i];
    else if (/^-[a-zA-Z]+$/.test(f)) {
      if (f.includes("q")) quiet = true;
      if (f.includes("v")) verbose = true;
    } else if (!f.startsWith("--")) names.push(f);
  }
  if (!names.length) throw new CmdError("Usage: killall [OPTION]... [--] NAME...", 1);
  let code = 0;
  for (const n of names) {
    const procs = processList(io.sys, io.ctx).filter((p) => (p.comm === n.slice(0, 15) || procComm(p.cmd) === n) && (!user || p.user === user));
    if (!procs.length) {
      if (!quiet) io.err(`${n}: no process found\n`);
      code = 1;
      continue;
    }
    for (const p of procs) {
      const e = deliver(io, p.pid, sig);
      if (e === "No such process") continue;
      if (e) {
        if (!quiet) io.err(`${n}(${p.pid}): ${e}\n`);
        code = 1;
      } else if (verbose) io.out(`Killed ${n}(${p.pid}) with signal ${SIGNALS[sig] ?? 0}\n`);
    }
  }
  return code;
}

async function pidof(args, io) {
  const names = args.filter((a) => !a.startsWith("-"));
  const single = args.includes("-s");
  const procs = processList(io.sys, io.ctx);
  const pids = procs.filter((p) => !p.kthread && names.some((n) => p.comm === n.slice(0, 15) || procComm(p.cmd) === n || p.cmd.split(" ")[0] === n)).map((p) => p.pid).sort((a, b) => b - a);
  if (!pids.length) return 1;
  io.out((single ? [pids[0]] : pids).join(" ") + "\n");
  return 0;
}

function topFrame(sys, ctx, o) {
  let procs = processList(sys, ctx, { self: ["top"] });
  const m = { total: 3911724, used: 612312, free: 2195620, cache: 1371216, avail: 3299412, swapTotal: 0, swapUsed: 0, ...(sys.host.mem || {}) };
  const mib = (k) => (k / 1024).toFixed(1).padStart(8);
  const cpu = sys.host.cpuSplit ?? [1.5, 0.5, 0.0, 97.8, 0.2, 0.0, 0.0, 0.0];
  let out = `top -${uptimeLine(sys)}\n`;
  out += `Tasks: ${String(procs.length).padStart(3)} total,   1 running, ${String(procs.length - 1).padStart(3)} sleeping,   0 stopped,   0 zombie\n`;
  out += `%Cpu(s): ${cpu.map((v, i) => `${v.toFixed(1).padStart(4)} ${["us", "sy", "ni", "id", "wa", "hi", "si", "st"][i]}`).join(", ")}\n`;
  out += `MiB Mem : ${mib(m.total)} total, ${mib(m.free)} free, ${mib(m.used)} used, ${mib(m.cache)} buff/cache\n`;
  out += `MiB Swap: ${mib(m.swapTotal)} total, ${mib(m.swapTotal - m.swapUsed)} free, ${mib(m.swapUsed)} used. ${mib(m.avail)} avail Mem\n\n`;
  out += "    PID USER      PR  NI    VIRT    RES    SHR S  %CPU  %MEM     TIME+ COMMAND\n";
  if (o.p) procs = procs.filter((p) => String(o.p).split(",").map(Number).includes(p.pid));
  if (o.u) procs = procs.filter((p) => p.user === o.u);
  const key = { "%MEM": "mem", RES: "rss", PID: "pid", "TIME+": "time" }[String(o.o ?? "").replace(/^[-+]/, "")] ?? "cpu";
  procs.sort((a, b) => b[key] - a[key] || a.pid - b.pid);
  for (const p of procs.slice(0, o.n2 ?? 40)) {
    const t = `${Math.floor(p.time / 60)}:${String(p.time % 60).padStart(2, "0")}.${String((p.pid * 7) % 100).padStart(2, "0")}`;
    out += `${String(p.pid).padStart(7)} ${shortUser(p.user).padEnd(8)} ${(p.kthread ? "0" : "20").padStart(3)} ${(p.kthread ? "-20" : "0").padStart(3)} ${String(p.vsz).padStart(7)} ${String(p.rss).padStart(6)} ${String(Math.floor(p.rss * 0.7)).padStart(6)} ${p.stat[0]} ${p.cpu.toFixed(1).padStart(5)} ${p.mem.toFixed(1).padStart(5)} ${t.padStart(9)} ${o.c ? p.cmd : p.comm}\n`;
  }
  return out;
}

async function top(args, io) {
  const { o } = getopt("top", args, "bcn:d:o:p:u:w::H1iSs", {});
  if (!o.b) throw new CmdError("top: failed tty get", 1);
  io.sys.noteRead("top");
  const n = o.n !== undefined ? Number(o.n) : Infinity;
  const delay = Number(o.d ?? 3);
  for (let i = 0; i < Math.min(n, 5); i++) {
    if (i) io.sys.advance(delay * 1000);
    io.out(topFrame(io.sys, io.ctx, o) + (i < n - 1 ? "\n" : ""));
  }
  if (n > 5) return blockForever(io);
  return 0;
}

async function vmstat(args, io) {
  const nums = args.filter((a) => /^\d+$/.test(a)).map(Number);
  const [delay, count] = [nums[0], nums[1] ?? (nums.length ? Infinity : 1)];
  const m = { free: 2195620, cache: 1371216, ...(io.sys.host.mem || {}) };
  const buff = Math.round(m.cache * 0.067);
  io.out("procs -----------memory---------- ---swap-- -----io---- -system-- -------cpu-------\n r  b   swpd   free   buff  cache   si   so    bi    bo   in   cs us sy id wa st gu\n");
  const row = (first) => ` ${first ? 1 : 0}  0      0 ${String(m.free).padStart(6)} ${String(buff).padStart(6)} ${String(m.cache - buff).padStart(6)}    0    0 ${String(first ? 12 : 0).padStart(5)} ${String(first ? 18 : 4).padStart(5)} ${String(first ? 104 : 61).padStart(4)} ${String(first ? 180 : 97).padStart(4)}  1  0 98  0  0  0\n`;
  for (let i = 0; i < Math.min(count, 10); i++) {
    if (i) io.sys.advance((delay || 1) * 1000);
    io.out(row(i === 0));
  }
  if (count > 10) return blockForever(io);
  return 0;
}

export const PROC_COMMANDS = { ps, pgrep, pkill, killall, pidof, kill, top, vmstat };
