// System information and tooling: df, free, uptime, uname, hostname, id, w,
// date, sleep, which, mount, findmnt, lsblk, logger, crontab, apt and dpkg,
// plus the tools that need a terminal or network the simulated hosts lack.
import { CmdError, blockForever, getopt, groupId, parseDuration, userInfo } from "./cmdutil.mjs";
import { bootTime, logJournal } from "./cmd-svc.mjs";
import { globToRegex } from "./shell.mjs";
import { parseDate, strftime } from "./text.mjs";
import { KB, MB, human } from "./vfs.mjs";

const KERNEL = "6.8.0-49-generic";
const KVER = "#49-Ubuntu SMP PREEMPT_DYNAMIC Mon Nov  4 02:06:24 UTC 2024";
const OS = "Ubuntu 24.04.1 LTS";

const TMPFS = [
  { dev: "tmpfs", mount: "/run", fstype: "tmpfs", size: 401 * MB, used: 1.1 * MB, opts: "rw,nosuid,nodev,noexec,relatime,size=400996k,mode=755,inode64" },
  { dev: "tmpfs", mount: "/dev/shm", fstype: "tmpfs", size: 1958 * MB, used: 0, opts: "rw,nosuid,nodev,inode64" },
  { dev: "tmpfs", mount: "/run/lock", fstype: "tmpfs", size: 5 * MB, used: 0, opts: "rw,nosuid,nodev,noexec,relatime,size=5120k,inode64" },
  { dev: "tmpfs", mount: "/run/user/1000", fstype: "tmpfs", size: 401 * MB, used: 12 * KB, opts: "rw,nosuid,nodev,relatime,size=400992k,nr_inodes=100248,mode=700,uid=1000,gid=1000,inode64" },
];
const PSEUDO = [
  "sysfs on /sys type sysfs (rw,nosuid,nodev,noexec,relatime)",
  "proc on /proc type proc (rw,nosuid,nodev,noexec,relatime)",
  "udev on /dev type devtmpfs (rw,nosuid,relatime,size=1972440k,nr_inodes=493110,mode=755,inode64)",
  "devpts on /dev/pts type devpts (rw,nosuid,noexec,relatime,gid=5,mode=620,ptmxmode=000)",
];

function devName(i) {
  return `/dev/sd${String.fromCharCode(97 + i)}1`;
}

// Disk and tmpfs mounts in df order, with live usage from the VFS.
export function mountRows(sys) {
  const usage = sys.fs.usage();
  const counts = new Map();
  for (const p of Object.keys(sys.fs.map)) {
    const m = sys.fs.mountFor(p);
    if (m) counts.set(m.mount, (counts.get(m.mount) ?? 0) + 1);
  }
  const disks = (sys.host.mounts || []).map((m, i) => {
    const used = usage.get(m.mount) ?? 0;
    const inodes = m.inodes ?? Math.floor(m.size / 16384);
    return {
      dev: m.dev ?? devName(i),
      mount: m.mount,
      fstype: m.fstype ?? "ext4",
      size: m.size,
      used,
      avail: Math.max(0, m.size - used - (m.reserved ?? 0)),
      opts: m.opts ?? (m.mount === "/" ? "rw,relatime,discard,errors=remount-ro,commit=30" : "rw,relatime"),
      inodes,
      iused: Math.min(inodes, (m.iused ?? (m.mount === "/" ? 71000 : 11)) + (counts.get(m.mount) ?? 0)),
    };
  });
  const tmp = TMPFS.map((t) => ({ ...t, avail: t.size - t.used, inodes: Math.floor(t.size / 4096), iused: 900 }));
  return [tmp[0], ...disks, tmp[1], tmp[2], tmp[3]];
}

function rowFor(rows, path) {
  let best = null;
  for (const r of rows) if (path === r.mount || path.startsWith(r.mount === "/" ? "/" : r.mount + "/")) if (!best || r.mount.length > best.mount.length) best = r;
  return best;
}

// Space-padded columns; `right` lists right-aligned column indexes. The last column is not padded.
function grid(rows, right = new Set(), mins = []) {
  const w = rows[0].map((_, i) => Math.max(mins[i] ?? 0, ...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 && !right.has(i) ? String(c) : right.has(i) ? String(c).padStart(w[i]) : String(c).padEnd(w[i]))).join(" ").replace(/\s+$/, "") + "\n").join("");
}

async function df(args, io) {
  const sys = io.sys;
  const { o, rest } = getopt("df", args, "ahHiklmPTt:x:B:", {
    all: "a", "human-readable": "h", si: "H", inodes: "i", local: "l", portability: "P", "print-type": "T", "type=": "t",
    "exclude-type=": "x", "block-size=": "B", "output=?": "output", total: "total", sync: "sync", "no-sync": "nosync", help: "help", version: "version",
  });
  if (o.version) return io.out("df (GNU coreutils) 9.4\n"), 0;
  if (o.help) return io.out("Usage: df [OPTION]... [FILE]...\nShow information about the file system on which each FILE resides,\nor all file systems by default.\n"), 0;
  let rows = mountRows(sys);
  let code = 0;
  if (rest.length) {
    const picked = [];
    for (const f of rest) {
      const p = io.abs(f);
      if (!sys.fs.exists(p)) {
        io.err(`df: ${f}: No such file or directory\n`);
        code = 1;
      } else picked.push(rowFor(rows, p));
    }
    rows = picked;
  }
  if (o.t) rows = rows.filter((r) => String(o.t).split(",").includes(r.fstype));
  if (o.x) rows = rows.filter((r) => !String(o.x).split(",").includes(r.fstype));
  sys.noteRead(`df:${rest.join(",") || "all"}`);
  if (!rows.length) {
    if (!code) io.err("df: no file systems processed\n");
    return 1;
  }
  let bs = 1024;
  let suffix = "";
  let label = "1K";
  if (o.m) [bs, label] = [MB, "1M"];
  if (o.B) {
    const m = /^(\d*)([KMGT]?)(i?B?)$/i.exec(String(o.B));
    if (!m) throw new CmdError(`df: invalid --block-size argument '${o.B}'`, 1);
    const mult = { "": 1, K: KB, M: MB, G: MB * 1024, T: MB * MB }[m[2].toUpperCase()];
    bs = (Number(m[1] || 1) || 1) * mult;
    suffix = m[1] ? "" : m[2].toUpperCase();
    label = `${m[1] || 1}${m[2].toUpperCase() || "B"}`;
  }
  const human1 = o.h || o.H;
  const size = (b) => (human1 ? human(b, !!o.H && !o.h) : Math.ceil(b / bs) + suffix);
  const count = (n) => (human1 ? human(n) : String(n));
  const pct = (u, a) => (u + a > 0 ? `${Math.ceil((u * 100) / (u + a))}%` : "-");
  const FIELDS = {
    source: ["Filesystem", (r) => r.dev, false, 14],
    fstype: ["Type", (r) => r.fstype, false, 4],
    itotal: ["Inodes", (r) => count(r.inodes), true, 5],
    iused: ["IUsed", (r) => count(r.iused), true, 5],
    iavail: ["IFree", (r) => count(r.inodes - r.iused), true, 5],
    ipcent: ["IUse%", (r) => pct(r.iused, r.inodes - r.iused), true, 5],
    size: [human1 ? "Size" : o.P ? `${bs}-blocks` : `${label}-blocks`, (r) => size(r.size), true, 5],
    used: ["Used", (r) => size(r.used), true, 5],
    avail: [human1 ? "Avail" : o.output !== undefined ? "Avail" : "Available", (r) => size(r.avail), true, 5],
    pcent: [o.P ? "Capacity" : "Use%", (r) => pct(r.used, r.avail), true, 4],
    file: ["File", (r) => r.file ?? "-", false, 0],
    target: ["Mounted on", (r) => r.mount, false, 0],
  };
  let keys;
  if (o.output !== undefined) {
    keys = o.output === true ? Object.keys(FIELDS) : String(o.output).split(",");
    for (const k of keys) if (!FIELDS[k]) throw new CmdError(`df: option --output: field '${k}' unknown\nTry 'df --help' for more information.`, 1);
  } else if (o.i) keys = ["source", ...(o.T ? ["fstype"] : []), "itotal", "iused", "iavail", "ipcent", "target"];
  else keys = ["source", ...(o.T ? ["fstype"] : []), "size", "used", "avail", "pcent", "target"];
  if (o.total) {
    const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
    rows = [...rows, { dev: "total", fstype: "-", size: sum("size"), used: sum("used"), avail: sum("avail"), inodes: sum("inodes"), iused: sum("iused"), mount: "-" }];
  }
  const table = [keys.map((k) => FIELDS[k][0]), ...rows.map((r) => keys.map((k) => FIELDS[k][1](r)))];
  io.out(grid(table, new Set(keys.map((k, i) => (FIELDS[k][2] ? i : -1))), keys.map((k) => FIELDS[k][3])));
  return code;
}

function freeSize(kib, o) {
  if (o.b) return String(kib * 1024);
  if (o.m) return String(Math.floor(kib / 1024));
  if (o.g) return String(Math.floor(kib / 1048576));
  if (!o.h) return String(kib);
  if (kib === 0) return "0B";
  const units = ["Ki", "Mi", "Gi", "Ti"];
  let v = kib;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return v < 10 ? `${v.toFixed(1)}${units[u]}` : `${Math.round(v)}${units[u]}`;
}

async function free(args, io) {
  const { o } = getopt("free", args, "bkmghltwVs:c:", { bytes: "b", kibi: "k", mebi: "m", gibi: "g", human: "h", lohi: "l", total: "t", wide: "w", "seconds=": "s", "count=": "c", si: "si", help: "help", version: "V" });
  if (o.V) return io.out("free from procps-ng 4.0.4\n"), 0;
  const m = { total: 3911724, used: 612312, free: 2195620, shared: 1132, cache: 1371216, avail: 3299412, swapTotal: 0, swapUsed: 0, ...(io.sys.host.mem || {}) };
  const f = (n) => freeSize(n, o).padStart(12);
  let out = `${" ".repeat(8)}${["total", "used", "free", "shared", "buff/cache", "available"].map((h) => h.padStart(12)).join("")}\n`;
  out += `${"Mem:".padEnd(8)}${[m.total, m.used, m.free, m.shared, m.cache, m.avail].map(f).join("")}\n`;
  out += `${"Swap:".padEnd(8)}${[m.swapTotal, m.swapUsed, m.swapTotal - m.swapUsed].map(f).join("")}\n`;
  if (o.t) out += `${"Total:".padEnd(8)}${[m.total + m.swapTotal, m.used + m.swapUsed, m.free + m.swapTotal - m.swapUsed].map(f).join("")}\n`;
  io.out(out);
  return 0;
}

export function uptimeLine(sys) {
  const now = sys.now();
  const up = Math.max(0, Math.floor((now - bootTime(sys)) / 60000));
  const d = Math.floor(up / 1440);
  const h = Math.floor((up % 1440) / 60);
  const mi = up % 60;
  const load = sys.host.load ?? [0.08, 0.03, 0.01];
  let s = ` ${strftime("%H:%M:%S", now)} up `;
  if (d) s += `${d} day${d === 1 ? "" : "s"}, `;
  s += h ? `${String(h).padStart(2)}:${String(mi).padStart(2, "0")}` : `${mi} min`;
  return `${s},  1 user,  load average: ${load.map((x) => x.toFixed(2)).join(", ")}`;
}

async function uptime(args, io) {
  const sys = io.sys;
  const { o } = getopt("uptime", args, "psV", { pretty: "p", since: "s", help: "help", version: "V" });
  if (o.V) return io.out("uptime from procps-ng 4.0.4\n"), 0;
  if (o.s) return io.out(strftime("%Y-%m-%d %H:%M:%S", bootTime(sys)) + "\n"), 0;
  if (o.p) {
    let m = Math.floor((sys.now() - bootTime(sys)) / 60000);
    const parts = [];
    for (const [n, w] of [[525600, "year"], [10080, "week"], [1440, "day"], [60, "hour"], [1, "minute"]]) {
      const k = Math.floor(m / n);
      m -= k * n;
      if (k) parts.push(`${k} ${w}${k === 1 ? "" : "s"}`);
    }
    return io.out(`up ${parts.join(", ") || "0 minutes"}\n`), 0;
  }
  io.out(uptimeLine(sys) + "\n");
  return 0;
}

async function uname(args, io) {
  const { o } = getopt("uname", args, "asnrvmpio", {
    all: "a", "kernel-name": "s", nodename: "n", "kernel-release": "r", "kernel-version": "v", machine: "m", processor: "p", "hardware-platform": "i", "operating-system": "o", help: "help", version: "version",
  });
  if (o.version) return io.out("uname (GNU coreutils) 9.4\n"), 0;
  const none = !Object.keys(o).length;
  const parts = [];
  const add = (k, v) => (o.a || o[k] || (none && k === "s")) && parts.push(v);
  add("s", "Linux");
  add("n", io.sys.hostName);
  add("r", KERNEL);
  add("v", KVER);
  add("m", "x86_64");
  add("p", "x86_64");
  add("i", "x86_64");
  add("o", "GNU/Linux");
  io.out(parts.join(" ") + "\n");
  return 0;
}

async function hostname(args, io) {
  const sys = io.sys;
  const { o, rest } = getopt("hostname", args, "fsdIiAV", { fqdn: "f", long: "f", short: "s", domain: "d", "all-ip-addresses": "I", "ip-address": "i", "all-fqdns": "A", help: "help", version: "V" });
  const fqdn = sys.host.fqdn ?? sys.hostName;
  if (rest.length) {
    if (!io.root) throw new CmdError("hostname: you must be root to change the host name", 1);
    sys.effect(`hostname:${rest[0]}`);
    return 0;
  }
  if (o.I) return io.out(`${[sys.host.ip, ...(sys.host.ips || [])].filter(Boolean).join(" ")} \n`), 0;
  if (o.i) return io.out(`${sys.host.ip ?? "127.0.1.1"}\n`), 0;
  if (o.A) return io.out(`${fqdn} \n`), 0;
  if (o.d) return io.out(`${fqdn.includes(".") ? fqdn.slice(fqdn.indexOf(".") + 1) : ""}\n`), 0;
  io.out(`${o.f ? fqdn : sys.hostName}\n`);
  return 0;
}

async function hostnamectl(args, io) {
  const sys = io.sys;
  if (args[0] === "set-hostname" || args[0] === "hostname" && args[1]) {
    if (!io.root) throw new CmdError("Could not set static hostname: Access denied", 1);
    sys.effect(`hostname:${args[1]}`);
    return 0;
  }
  io.out(` Static hostname: ${sys.hostName}\n       Icon name: computer-vm\n         Chassis: vm\n      Machine ID: 3f1c2a9e8b7d4c6f9e0a1b2c3d4e5f60\n         Boot ID: 9d2b7c41e5a84f0c8b3a6d1e2f4c5b7a\n  Virtualization: kvm\nOperating System: ${OS}\n          Kernel: Linux ${KERNEL}\n    Architecture: x86-64\n Hardware Vendor: QEMU\n  Hardware Model: Standard PC _Q35 + ICH9, 2009_\n`);
  return 0;
}

async function timedatectl(args, io) {
  const now = io.sys.now();
  if (args[0] && args[0] !== "status") {
    if (!io.root) throw new CmdError("Failed to set time: Access denied", 1);
    io.sys.effect(`timedatectl:${args[0]}`);
    return 0;
  }
  io.out(`               Local time: ${strftime("%a %Y-%m-%d %H:%M:%S UTC", now)}\n           Universal time: ${strftime("%a %Y-%m-%d %H:%M:%S UTC", now)}\n                 RTC time: ${strftime("%a %Y-%m-%d %H:%M:%S", now)}\n                Time zone: Etc/UTC (UTC, +0000)\nSystem clock synchronized: yes\n              NTP service: active\n          RTC in local TZ: no\n`);
  return 0;
}

async function id(args, io) {
  const sys = io.sys;
  const { o, rest } = getopt("id", args, "ugGnrz", { user: "u", group: "g", groups: "G", name: "n", real: "r", zero: "z", help: "help", version: "version" });
  const name = rest[0] ?? io.user;
  const info = userInfo(sys, name);
  if (!info) throw new CmdError(`id: '${name}': no such user`, 1);
  const gid = groupId(sys, info.gid) ?? info.uid;
  const groups = info.groups ?? [info.gid];
  if (o.u) io.out(`${o.n ? name : info.uid}\n`);
  else if (o.g) io.out(`${o.n ? info.gid : gid}\n`);
  else if (o.G) io.out(groups.map((g) => (o.n ? g : groupId(sys, g))).join(" ") + "\n");
  else io.out(`uid=${info.uid}(${name}) gid=${gid}(${info.gid}) groups=${groups.map((g) => `${groupId(sys, g)}(${g})`).join(",")}\n`);
  return 0;
}

async function groups(args, io) {
  const names = args.length ? args : [null];
  let code = 0;
  for (const n of names) {
    const info = userInfo(io.sys, n ?? io.user);
    if (!info) {
      io.err(`groups: '${n}': no such user\n`);
      code = 1;
      continue;
    }
    io.out(`${n ? `${n} : ` : ""}${(info.groups ?? [info.gid]).join(" ")}\n`);
  }
  return code;
}

function session(sys) {
  return { user: sys.state.loginUser ?? "ops", from: sys.state.clientIp ?? "10.0.0.5", at: sys.state.loginAt ?? sys.state.epoch };
}

async function w(args, io) {
  const s = session(io.sys);
  const head = args.includes("-h") || args.includes("--no-header");
  let out = head ? "" : `${uptimeLine(io.sys)}\nUSER     TTY      FROM             LOGIN@   IDLE   JCPU   PCPU  WHAT\n`;
  out += `${s.user.padEnd(8)} pts/0    ${s.from.padEnd(16)} ${strftime("%H:%M", s.at)}    0.00s  0.04s  0.00s w\n`;
  io.out(out);
  return 0;
}

async function who(args, io) {
  const s = session(io.sys);
  if (args.includes("-b") || args.includes("--boot")) return io.out(`         system boot  ${strftime("%Y-%m-%d %H:%M", bootTime(io.sys))}\n`), 0;
  if (args.includes("-r")) return io.out(`         run-level 5  ${strftime("%Y-%m-%d %H:%M", bootTime(io.sys))}\n`), 0;
  io.out(`${s.user.padEnd(8)} pts/0        ${strftime("%Y-%m-%d %H:%M", s.at)} (${s.from})\n`);
  return 0;
}

async function date(args, io) {
  const sys = io.sys;
  const { o, rest } = getopt("date", args, "d:f:I::r:Rs:u", {
    "date=": "d", "file=": "f", "iso-8601=?": "I", "reference=": "r", "rfc-email": "R", "rfc-2822": "R", "rfc-3339=": "rfc", "set=": "s", utc: "u", universal: "u", debug: "debug", help: "help", version: "version",
  });
  if (o.version) return io.out("date (GNU coreutils) 9.4\n"), 0;
  let ms = sys.now();
  if (o.d !== undefined) {
    const v = parseDate(String(o.d), ms);
    if (v === null) throw new CmdError(`date: invalid date '${o.d}'`, 1);
    ms = v;
  }
  if (o.r !== undefined) {
    const st = sys.fs.stat(io.abs(String(o.r)));
    if (!st) throw new CmdError(`date: ${o.r}: No such file or directory`, 1);
    ms = st.mtime;
  }
  let fmt = "%a %b %e %H:%M:%S %Z %Y";
  if (o.I !== undefined) fmt = { true: "%Y-%m-%d", date: "%Y-%m-%d", hours: "%Y-%m-%dT%H%:z", minutes: "%Y-%m-%dT%H:%M%:z", seconds: "%Y-%m-%dT%H:%M:%S%:z", ns: "%Y-%m-%dT%H:%M:%S,%N%:z" }[String(o.I)];
  if (!fmt) throw new CmdError(`date: invalid argument '${o.I}' for '--iso-8601'`, 1);
  if (o.R) fmt = "%a, %d %b %Y %H:%M:%S %z";
  if (o.rfc) fmt = { date: "%Y-%m-%d", seconds: "%Y-%m-%d %H:%M:%S%:z", ns: "%Y-%m-%d %H:%M:%S.%N%:z" }[o.rfc];
  if (!fmt) throw new CmdError(`date: invalid argument '${o.rfc}' for '--rfc-3339'`, 1);
  for (const a of rest) {
    if (a.startsWith("+")) fmt = a.slice(1);
    else throw new CmdError(`date: invalid date '${a}'`, 1);
  }
  if (o.s !== undefined) {
    const v = parseDate(String(o.s), sys.now());
    if (v === null) throw new CmdError(`date: invalid date '${o.s}'`, 1);
    if (!io.root) {
      io.err("date: cannot set date: Operation not permitted\n");
      io.out(strftime(fmt, v) + "\n");
      return 1;
    }
    sys.effect("date:set");
    ms = v;
  }
  io.out(strftime(fmt, ms) + "\n");
  return 0;
}

async function sleep(args, io) {
  if (!args.length) throw new CmdError("sleep: missing operand\nTry 'sleep --help' for more information.", 1);
  let total = 0;
  for (const a of args) {
    const v = /^inf(inity)?$/.test(a) ? Infinity : parseDuration(a);
    if (Number.isNaN(v)) throw new CmdError(`sleep: invalid time interval '${a}'\nTry 'sleep --help' for more information.`, 1);
    total += v;
  }
  const limit = io.ctx.timeoutSec;
  if (limit !== undefined && total > limit) {
    io.sys.advance(limit * 1000);
    return 124;
  }
  if (total > 600) {
    io.sys.advance(600000);
    io.err("hostctl: the command ran too long and was stopped\n");
    return 124;
  }
  io.sys.advance(Math.round(total * 1000));
  return 0;
}

const SBIN = new Set(["nginx", "sshd", "ufw", "iptables", "ip6tables", "ip", "sysctl", "useradd", "usermod", "userdel", "groupadd", "visudo", "cron", "rsyslogd", "logrotate", "reboot", "poweroff", "shutdown", "halt", "fdisk", "blkid", "mkfs", "fail2ban-server", "service", "nft", "iptables-save"]);
const DISPATCH = new Set(["sudo", "timeout", "nohup", "env", "printenv", "bash", "sh", "dash", "su", "xargs", "watch", "nice", "ionice", "stdbuf"]);

export function binPath(sys, ctx, name) {
  if (name.includes("/")) return sys.fs.exists(sys.abs(name, ctx)) ? name : null;
  if (DISPATCH.has(name)) return `/usr/bin/${name}`;
  const fn = sys.lookup(name, ctx);
  if (!fn) return null;
  if (fn.path !== undefined) return fn.path;
  return SBIN.has(name) ? `/usr/sbin/${name}` : `/usr/bin/${name}`;
}

async function which(args, io) {
  let code = 0;
  const names = args.filter((a) => !a.startsWith("-"));
  if (!names.length) return 1;
  for (const n of names) {
    const p = binPath(io.sys, io.ctx, n);
    if (p) io.out(p + "\n");
    else code = 1;
  }
  return code;
}

async function whereis(args, io) {
  for (const n of args.filter((a) => !a.startsWith("-"))) {
    const p = binPath(io.sys, io.ctx, n);
    io.out(p ? `${n}: ${p} /usr/share/man/man${SBIN.has(n) ? 8 : 1}/${n}.${SBIN.has(n) ? 8 : 1}.gz\n` : `${n}:\n`);
  }
  return 0;
}

function mountLines(sys) {
  const rows = mountRows(sys);
  return [...PSEUDO, ...rows.map((r) => `${r.dev} on ${r.mount} type ${r.fstype} (${r.opts})`)];
}

async function mount(args, io) {
  const ops = args.filter((a) => !/^-[lv]$/.test(a));
  if (!ops.length || (ops[0] === "-t" && ops.length === 2)) {
    let lines = mountLines(io.sys);
    if (ops[0] === "-t") lines = lines.filter((l) => l.includes(` type ${ops[1]} `));
    io.out(lines.join("\n") + "\n");
    return 0;
  }
  if (!io.root) throw new CmdError(`mount: ${ops[ops.length - 1]}: must be superuser to use mount.`, 1);
  io.sys.effect(`mount:${ops.join(" ")}`);
  return 0;
}

async function umount(args, io) {
  if (!io.root) throw new CmdError(`umount: ${args[args.length - 1] ?? ""}: must be superuser to unmount.`, 32);
  io.sys.effect(`umount:${args.join(" ")}`);
  return 0;
}

async function findmnt(args, io) {
  const sys = io.sys;
  const { o, rest } = getopt("findmnt", args, "nlrDT:o:t:S:M:", { noheadings: "n", list: "l", raw: "r", df: "D", "target=": "T", "output=": "o", "types=": "t", "source=": "S", "mountpoint=": "M" });
  const rows = mountRows(sys);
  let pick = rows;
  if (o.T) pick = [rowFor(rows, io.abs(String(o.T)))].filter(Boolean);
  else if (o.M) pick = rows.filter((r) => r.mount === io.abs(String(o.M)));
  else if (o.S) pick = rows.filter((r) => r.dev === o.S);
  else if (rest.length) pick = rows.filter((r) => r.mount === rest[0] || r.dev === rest[0] || r.mount === io.abs(rest[0]));
  if (o.t) pick = pick.filter((r) => String(o.t).split(",").includes(r.fstype));
  if (!pick.length) return 1;
  const cols = o.o ? String(o.o).toUpperCase().split(",") : o.D ? ["SOURCE", "FSTYPE", "SIZE", "USED", "AVAIL", "USE%", "TARGET"] : ["TARGET", "SOURCE", "FSTYPE", "OPTIONS"];
  const tree = !o.l && !o.r && !o.D && !o.T && !o.M && !o.S && !rest.length;
  const sorted = [...pick].sort((a, b) => (a.mount < b.mount ? -1 : 1));
  const depth = (r) => sorted.filter((p) => p !== r && (p.mount === "/" || r.mount.startsWith(p.mount + "/"))).length;
  const val = (r, c, i) => {
    const prefix = tree && i === 0 && r.mount !== "/" ? "|  ".repeat(Math.max(0, depth(r) - 1)) + (sorted.indexOf(r) === sorted.length - 1 ? "`-" : "|-") : "";
    const v = { TARGET: r.mount, SOURCE: r.dev, FSTYPE: r.fstype, OPTIONS: r.opts, SIZE: human(r.size), USED: human(r.used), AVAIL: human(r.avail), "USE%": `${Math.ceil((r.used * 100) / Math.max(1, r.used + r.avail))}%` }[c];
    if (v === undefined) throw new CmdError(`findmnt: unknown column: ${c}`, 1);
    return prefix + v;
  };
  const table = [cols, ...sorted.map((r) => cols.map((c, i) => val(r, c, i)))];
  if (o.n) table.shift();
  io.out(o.r ? table.map((r) => r.join(" ") + "\n").join("") : grid(table));
  return 0;
}

function lsSize(b) {
  const units = ["B", "K", "M", "G", "T"];
  let v = b;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  const r = Math.round(v * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)}${units[u]}`;
}

async function lsblk(args, io) {
  const disks = new Map();
  (io.sys.host.mounts || []).forEach((m, i) => {
    const dev = (m.dev ?? devName(i)).replace(/^\/dev\//, "");
    const mm = /^([a-z]+?)(p?\d+)$/.exec(dev);
    const disk = mm ? mm[1].replace(/n\d+$/, "") : dev;
    const d = disks.get(disk) ?? { parts: [], idx: disks.size };
    d.parts.push({ name: dev, size: m.size, mount: m.mount });
    disks.set(disk, d);
  });
  const rows = [["NAME", "MAJ:MIN", "RM", "SIZE", "RO", "TYPE", "MOUNTPOINTS"]];
  for (const [name, d] of disks) {
    const total = d.parts.reduce((a, p) => a + p.size, 0) + MB;
    rows.push([name, `8:${d.idx * 16}`, "0", lsSize(total), "0", "disk", ""]);
    d.parts.forEach((p, j) => rows.push([`${j === d.parts.length - 1 ? "`-" : "|-"}${p.name}`, `8:${d.idx * 16 + j + 1}`, "0", lsSize(p.size), "0", "part", p.mount]));
  }
  io.out(grid(rows, new Set([2, 3, 4])));
  return 0;
}

const PRIO = { emerg: 0, alert: 1, crit: 2, err: 3, error: 3, warning: 4, warn: 4, notice: 5, info: 6, debug: 7 };

async function logger(args, io) {
  const { o, rest } = getopt("logger", args, "t:p:if:sn:P:T", { "tag=": "t", "priority=": "p", id: "i", "file=": "f", stderr: "s", "server=": "n", "port=": "P", tcp: "T", "journald=?": "journald" });
  const prio = o.p ? PRIO[String(o.p).split(".").pop()] : 5;
  if (prio === undefined) throw new CmdError(`logger: unknown priority name: ${o.p}`, 1);
  let msgs = rest.length ? [rest.join(" ")] : [];
  if (!msgs.length) {
    const text = o.f ? io.sys.fs.read(io.abs(String(o.f)), io.ctx).text ?? "" : await io.stdin();
    msgs = text.split("\n").filter(Boolean);
  }
  for (const msg of msgs) {
    logJournal(io.sys, { ident: o.t ?? io.user, pid: o.i ? 60000 + (io.sys.state.seq ?? 0) : undefined, msg, prio, user: io.user });
    if (o.s) io.err(`${o.t ?? io.user}: ${msg}\n`);
  }
  return 0;
}

async function crontab(args, io) {
  const sys = io.sys;
  const { o, rest } = getopt("crontab", args, "u:lreis", {});
  const user = o.u ?? io.user;
  if (o.u && !io.root && o.u !== io.user) throw new CmdError("must be privileged to use -u", 1);
  const tabs = (sys.host.crontabs ??= {});
  if (o.l || o.r) {
    if (tabs[user] === undefined) throw new CmdError(`no crontab for ${user}`, 1);
    if (o.l) return io.out(tabs[user]), 0;
    sys.effect(`crontab:remove:${user}`);
    delete tabs[user];
    return 0;
  }
  if (o.e) {
    if (tabs[user] === undefined) io.err(`no crontab for ${user} - using an empty one\n`);
    io.err('Error opening terminal: unknown.\ncrontab: "/usr/bin/sensible-editor" exited with status 1\n');
    return 1;
  }
  const src = rest[0] ?? "-";
  let text;
  if (src === "-") text = await io.stdin();
  else {
    const r = sys.fs.read(io.abs(src), io.ctx);
    if (r.error) throw new CmdError(`${src}: ${r.error}`, 1);
    text = r.text;
  }
  const bad = text.split("\n").findIndex((l) => l.trim() && !l.trim().startsWith("#") && !/^\s*@(reboot|yearly|annually|monthly|weekly|daily|midnight|hourly)\s+\S/.test(l) && !/^\s*\w+=/.test(l) && l.trim().split(/\s+/).length < 6);
  if (bad >= 0) throw new CmdError(`"${src}":${bad + 1}: bad minute\nerrors in crontab file, can't install.`, 1);
  sys.effect(`crontab:${user}`);
  tabs[user] = text.endsWith("\n") || !text ? text : text + "\n";
  return 0;
}

const BASE_PACKAGES = {
  "coreutils": ["9.4-3ubuntu6", "GNU core utilities"],
  "cron": ["3.0pl1-184ubuntu2", "process scheduling daemon"],
  "curl": ["8.5.0-2ubuntu10.5", "command line tool for transferring data with URL syntax"],
  "openssh-server": ["1:9.6p1-3ubuntu13.5", "secure shell (SSH) server, for secure access from remote machines"],
  "rsync": ["3.2.7-1ubuntu1", "fast, versatile, remote (and local) file-copying tool"],
  "rsyslog": ["8.2312.0-3ubuntu9", "reliable system and kernel logging daemon"],
  "systemd": ["255.4-1ubuntu8.4", "system and service manager"],
  "ufw": ["0.36.2-6", "program for managing a Netfilter firewall"],
};

function packages(sys) {
  const extra = Object.fromEntries(Object.entries(sys.host.packages || {}).map(([k, v]) => [k, Array.isArray(v) ? v : [v, ""]]));
  const all = { ...BASE_PACKAGES, ...extra };
  for (const k of sys.host.removedPackages || []) delete all[k];
  return all;
}

const APT_LOCK = "E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)\nE: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?\n";
const APT_READ = "Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n";

async function apt(args, io, name = "apt") {
  const sys = io.sys;
  const yes = args.some((a) => /^(-y|--yes|--assume-yes|-qq?y|-yq)$/.test(a));
  const ops = args.filter((a) => !a.startsWith("-"));
  const [verb, ...pkgs] = ops;
  const pk = packages(sys);
  if (name === "apt") io.err("\nWARNING: apt does not have a stable CLI interface. Use with caution in scripts.\n\n");
  if (verb === "list") {
    const rows = Object.entries(pk).filter(([n]) => !pkgs.length || pkgs.some((p) => globToRegex(p).test(n)));
    io.out("Listing... Done\n" + rows.map(([n, [v]]) => `${n}/noble-updates,now ${v} amd64 [installed]\n`).join(""));
    return 0;
  }
  if (verb === "policy" || verb === "show") {
    for (const p of pkgs) io.out(pk[p] ? `${p}:\n  Installed: ${pk[p][0]}\n  Candidate: ${pk[p][0]}\n  Version table:\n *** ${pk[p][0]} 500\n        500 http://archive.ubuntu.com/ubuntu noble-updates/main amd64 Packages\n        100 /var/lib/dpkg/status\n` : `N: Unable to locate package ${p}\n`);
    return 0;
  }
  if (!verb) throw new CmdError(`${name}: missing command`, 1);
  if (!["install", "remove", "purge", "upgrade", "full-upgrade", "dist-upgrade", "autoremove", "update", "reinstall"].includes(verb)) throw new CmdError(`E: Invalid operation ${verb}`, 100);
  if (!io.root) {
    io.err(verb === "update" ? "Reading package lists... Done\nE: Could not open lock file /var/lib/apt/lists/lock - open (13: Permission denied)\nE: Unable to lock directory /var/lib/apt/lists/\n" : APT_LOCK);
    return 100;
  }
  sys.effect(`apt:${verb}${pkgs.length ? ":" + pkgs.join(",") : ""}`);
  if (verb === "update") {
    io.out("Ign:1 http://archive.ubuntu.com/ubuntu noble InRelease\nErr:1 http://archive.ubuntu.com/ubuntu noble InRelease\n  Temporary failure resolving 'archive.ubuntu.com'\nReading package lists... Done\n");
    io.err("W: Failed to fetch http://archive.ubuntu.com/ubuntu/dists/noble/InRelease  Temporary failure resolving 'archive.ubuntu.com'\nW: Some index files failed to download. They have been ignored, or old ones used instead.\n");
    return 0;
  }
  io.out(APT_READ);
  if (verb === "remove" || verb === "purge") {
    const have = pkgs.filter((p) => pk[p]);
    if (!have.length) return io.out(`Package '${pkgs[0]}' is not installed, so not removed\n0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n`), 0;
    io.out(`The following packages will be REMOVED:\n  ${have.join(" ")}\n0 upgraded, 0 newly installed, ${have.length} to remove and 0 not upgraded.\n`);
    if (!yes) {
      io.out("Do you want to continue? [Y/n] ");
      const line = await io.readLine();
      if (line === null || !/^\s*y/i.test(line)) return io.out("Abort.\n"), 1;
    }
    (sys.host.removedPackages ??= []).push(...have);
    for (const p of have) io.out(`Removing ${p} (${pk[p][0]}) ...\n`);
    sys.hook("packageRemoved", have);
    return 0;
  }
  if (verb === "install" || verb === "reinstall") {
    const missing = pkgs.filter((p) => !pk[p]);
    for (const p of pkgs.filter((x) => pk[x])) if (verb === "install") io.out(`${p} is already the newest version (${pk[p][0]}).\n`);
    if (!missing.length) return io.out("0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n"), 0;
    io.err(`E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/main/${missing[0][0]}/${missing[0]}  Temporary failure resolving 'archive.ubuntu.com'\nE: Unable to fetch some archives, maybe run apt-get update or try with --fix-missing?\n`);
    return 100;
  }
  io.out("Calculating upgrade... Done\n0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n");
  return 0;
}

async function dpkg(args, io) {
  const pk = packages(io.sys);
  const mode = args.find((a) => /^(-l|-s|-L|--list|--status|--listfiles|-W|--show)$/.test(a));
  const names = args.filter((a) => !a.startsWith("-"));
  if (mode === "-s" || mode === "--status") {
    let code = 0;
    for (const n of names) {
      if (!pk[n]) {
        io.err(`dpkg-query: package '${n}' is not installed and no information is available\n`);
        code = 1;
      } else io.out(`Package: ${n}\nStatus: install ok installed\nPriority: optional\nArchitecture: amd64\nVersion: ${pk[n][0]}\nDescription: ${pk[n][1]}\n\n`);
    }
    return code;
  }
  if (mode === "-l" || mode === "--list" || mode === "-W" || mode === "--show") {
    const rows = Object.entries(pk).filter(([n]) => !names.length || names.some((p) => globToRegex(p).test(n)));
    if (!rows.length) throw new CmdError(`dpkg-query: no packages found matching ${names[0]}`, 1);
    if (mode === "-W" || mode === "--show") return io.out(rows.map(([n, [v]]) => `${n}\t${v}\n`).join("")), 0;
    io.out("Desired=Unknown/Install/Remove/Purge/Hold\n| Status=Not/Inst/Conf-files/Unpacked/halF-conf/Half-inst/trig-aWait/Trig-pend\n|/ Err?=(none)/Reinst-required (Status,Err: uppercase=bad)\n||/ Name                Version                 Architecture Description\n+++-===================-=======================-============-================================\n");
    io.out(rows.map(([n, [v, d]]) => `ii  ${n.padEnd(19)} ${v.padEnd(23)} amd64        ${d}\n`).join(""));
    return 0;
  }
  if (!io.root) throw new CmdError("dpkg: error: requested operation requires superuser privilege", 2);
  io.sys.effect(`dpkg:${args.join(" ")}`);
  return 0;
}

async function vim(args, io) {
  io.err("Vim: Warning: Output is not to a terminal\nVim: Warning: Input is not from a terminal\n");
  return blockForever(io);
}

async function noTerminal(args, io) {
  io.err("Error opening terminal: unknown.\n");
  return 1;
}

async function ssh(args, io) {
  io.err("Host key verification failed.\n");
  return 255;
}

async function scp(args, io) {
  const ops = args.filter((a) => !a.startsWith("-"));
  if (ops.some((a) => /^[^/]*:/.test(a))) {
    io.err("Host key verification failed.\nscp: Connection closed\n");
    return 255;
  }
  return io.run(["cp", ...(args.includes("-r") ? ["-r"] : []), ...(args.includes("-p") ? ["-p"] : []), ...ops]);
}

const RSYNC_ERR = "rsync error: syntax or usage error (code 1) at main.c(1795) [client=3.2.7]";
const RSYNC_LONG = /^--(archive|recursive|verbose|dry-run|progress|human-readable|compress|partial|stats|checksum|times|perms|owner|group|links|numeric-ids|sparse|hard-links|acls|xattrs|itemize-changes|delete|info=.*|exclude=.*|include=.*)$/;

async function rsync(args, io) {
  let dry = false;
  let verbose = false;
  const files = [];
  for (const a of args) {
    if (a === "--version") return io.out("rsync  version 3.2.7  protocol version 31\n"), 0;
    if (a.startsWith("--")) {
      if (!RSYNC_LONG.test(a)) throw new CmdError(`rsync: unrecognized option '${a}'\n${RSYNC_ERR}`, 1);
      if (a === "--dry-run") dry = true;
      if (a === "--verbose") verbose = true;
    } else if (a.startsWith("-") && a.length > 1) {
      for (const c of a.slice(1)) {
        if (!"arlptgoDhPzcSHAXiuxWvn".includes(c)) throw new CmdError(`rsync: -${c}: unknown option\n${RSYNC_ERR}`, 1);
        if (c === "n") dry = true;
        if (c === "v") verbose = true;
      }
    } else files.push(a);
  }
  if (files.some((f) => /^[^/]*:/.test(f))) {
    io.err("Host key verification failed.\nrsync: connection unexpectedly closed (0 bytes received so far) [sender]\nrsync error: unexplained error (code 255) at io.c(232) [sender=3.2.7]\n");
    return 255;
  }
  if (files.length < 2) throw new CmdError(`rsync: no destination given\n${RSYNC_ERR}`, 1);
  const dst = files.pop();
  const srcs = files.map((s) => (s.endsWith("/") && s !== "/" ? s + "." : s));
  if (verbose || dry) io.out("sending incremental file list\n" + files.map((f) => f.replace(/\/$/, "").split("/").pop() + "\n").join(""));
  if (dry) return io.out("\nsent 0 bytes  received 0 bytes  0.00 bytes/sec\ntotal size is 0  speedup is 0.00 (DRY RUN)\n"), 0;
  if (dst.endsWith("/") && !io.sys.fs.exists(io.abs(dst))) {
    const c = await io.run(["mkdir", "-p", dst]);
    if (c) return 11;
  }
  const code = await io.run(["cp", "-a", ...srcs, dst]);
  if (code) {
    io.err("rsync error: some files/attrs were not transferred (see previous errors) (code 23) at main.c(1338) [sender=3.2.7]\n");
    return 23;
  }
  if (verbose) io.out("\nsent 4,096 bytes  received 35 bytes  8,262.00 bytes/sec\ntotal size is 4,096  speedup is 0.99\n");
  return 0;
}

export const SYS_COMMANDS = {
  df, free, uptime, uname, hostname, hostnamectl, timedatectl, id, groups, w, who,
  whoami: async (args, io) => (io.out(io.user + "\n"), 0),
  users: async (args, io) => (io.out(session(io.sys).user + "\n"), 0),
  nproc: async (args, io) => (io.out(`${io.sys.host.cpus ?? 2}\n`), 0),
  clear: async (args, io) => (io.err("TERM environment variable not set.\n"), 1),
  date, sleep, which, whereis, mount, umount, findmnt, lsblk, logger, crontab,
  apt: (a, io) => apt(a, io, "apt"),
  "apt-get": (a, io) => apt(a, io, "apt-get"),
  "apt-cache": (a, io) => apt(a, io, "apt-cache"),
  dpkg, "dpkg-query": dpkg,
  vim, vi: vim, view: vim, "vim.basic": vim, "vim.tiny": vim,
  nano: noTerminal, pico: noTerminal, editor: noTerminal, "sensible-editor": noTerminal,
  ssh, sftp: ssh, scp, rsync,
};
