// Shared helpers for simulator commands: option parsing, input reading,
// file writing and common formatting.
import { strftime } from "./text.mjs";
import { decodeBlob, encodeBlob } from "./vfs.mjs";

export class CmdError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.userMessage = message.endsWith("\n") ? message : message + "\n";
    this.code = code;
  }
}

// GNU-style option parser. `short` uses getopt syntax ("nk:i::"), `long`
// maps names to keys, with "name=" taking a value and "name=?" an optional one.
export function getopt(name, args, short, long = {}, { usageCode = 1, stopAtOperand = false } = {}) {
  const takes = new Map();
  for (let i = 0; i < short.length; i++) {
    const c = short[i];
    let mode = 0;
    if (short[i + 1] === ":") {
      mode = short[i + 2] === ":" ? 2 : 1;
      i += mode;
    }
    takes.set(c, mode);
  }
  const longs = new Map();
  for (const [k, v] of Object.entries(long)) {
    const optional = k.endsWith("=?");
    const arg = optional || k.endsWith("=");
    const nm = k.replace(/=\??$/, "");
    longs.set(nm, { key: v ?? nm, arg, optional });
  }
  const o = {};
  const all = {};
  const rest = [];
  const set = (key, v) => {
    o[key] = v;
    (all[key] ??= []).push(v);
  };
  const bad = (msg) => {
    throw new CmdError(`${name}: ${msg}\nTry '${name} --help' for more information.`, usageCode);
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      rest.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const nm = eq > 0 ? a.slice(2, eq) : a.slice(2);
      let d = longs.get(nm);
      if (!d) {
        const cands = [...longs.keys()].filter((k) => k.startsWith(nm));
        if (cands.length === 1) d = longs.get(cands[0]);
      }
      if (!d) bad(`unrecognized option '${a}'`);
      if (d.arg) {
        if (eq > 0) set(d.key, a.slice(eq + 1));
        else if (d.optional) set(d.key, true);
        else if (i + 1 < args.length) set(d.key, args[++i]);
        else bad(`option '${a}' requires an argument`);
      } else set(d.key, true);
      continue;
    }
    if (a.startsWith("-") && a.length > 1) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (!takes.has(c)) bad(`invalid option -- '${c}'`);
        const mode = takes.get(c);
        if (mode === 1) {
          if (j + 1 < a.length) set(c, a.slice(j + 1));
          else if (i + 1 < args.length) set(c, args[++i]);
          else bad(`option requires an argument -- '${c}'`);
          break;
        }
        if (mode === 2) {
          set(c, j + 1 < a.length ? a.slice(j + 1) : true);
          break;
        }
        set(c, true);
      }
      continue;
    }
    if (stopAtOperand) {
      rest.push(...args.slice(i));
      break;
    }
    rest.push(a);
  }
  return { o, all, rest };
}

function binaryText(entry) {
  if (entry?.gz || entry?.tarList) return encodeBlob(entry);
  const seed = String(entry?.s ?? 0);
  let s = "\x1f\x8b\x08\x00";
  for (let i = 0; i < 48; i++) s += String.fromCharCode(33 + ((seed.charCodeAt(i % seed.length) * 31 + i * 17) % 90));
  return s + "\n";
}

// Reads one input operand. "-" means stdin. Returns { name, text } or { name, error }.
export async function readInput(io, name) {
  if (name === "-" || name === "/dev/stdin") {
    const text = await io.stdin();
    const blob = decodeBlob(text);
    if (blob?.gz && blob.c !== undefined) return { name: "-", text, binary: true, gzText: blob.c, entry: blob };
    if (blob) return { name: "-", text, binary: true, entry: blob };
    return { name: "-", text };
  }
  const path = io.abs(name);
  if (path === "/dev/null") return { name, path, text: "" };
  const r = io.sys.fs.read(path, io.ctx);
  if (r.error) return { name, path, error: r.error, dir: !!r.dir };
  if (r.binary) {
    if (r.entry?.gz && r.entry.c !== undefined) return { name, path, text: binaryText(r.entry), binary: true, gzText: r.entry.c, entry: r.entry };
    return { name, path, text: binaryText(r.entry), binary: true, entry: r.entry };
  }
  return { name, path, text: r.text, entry: r.entry };
}

// Writes a file as the calling user. Returns an error string or null.
export function writeFile(io, path, text, { append = false } = {}) {
  if (path === "/dev/null") return null;
  if (path === "/dev/stdout") {
    io.out(text);
    return null;
  }
  if (path === "/dev/stderr") {
    io.err(text);
    return null;
  }
  const err = io.sys.fs.writeError(path, io.ctx);
  if (err) return err;
  return io.sys.fs.write(path, text, io.ctx, { append });
}

export function modeString(st) {
  const m = st.mode;
  const bits = "rwxrwxrwx";
  let s = st.type === "dir" ? "d" : "-";
  for (let i = 0; i < 9; i++) s += m & (1 << (8 - i)) ? bits[i] : "-";
  return s;
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function lsTime(ms, nowMs) {
  const d = new Date(ms);
  const day = String(d.getUTCDate()).padStart(2, " ");
  const recent = nowMs - ms < 182 * 86400000 && ms - nowMs < 3600000;
  if (recent) return `${MON[d.getUTCMonth()]} ${day} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  return `${MON[d.getUTCMonth()]} ${day}  ${d.getUTCFullYear()}`;
}

export function journalTime(ms) {
  return strftime("%b %d %H:%M:%S", ms);
}

export function isoFull(ms) {
  return strftime("%Y-%m-%d %H:%M:%S", ms) + "." + String(ms % 1000).padStart(3, "0") + "000000 +0000";
}

export function pad(s, w, right = false) {
  s = String(s);
  return right ? s.padStart(w) : s.padEnd(w);
}

// Formats rows into aligned columns. align[i] === "r" right-aligns column i.
export function table(rows, { align = [], sep = " ", lastFree = true } = {}) {
  const widths = [];
  for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, String(c).length)));
  return rows
    .map((r) =>
      r
        .map((c, i) => {
          if (i === r.length - 1 && lastFree && align[i] !== "r") return String(c);
          return align[i] === "r" ? String(c).padStart(widths[i]) : String(c).padEnd(widths[i]);
        })
        .join(sep)
        .replace(/\s+$/, ""),
    )
    .join("\n");
}

export function parseDuration(s) {
  const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(String(s ?? "").trim());
  if (!m) return NaN;
  return Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]];
}

// Simulates a command that would block until the client gives up.
export async function blockForever(io, { onAdvance = null } = {}) {
  const limit = io.ctx.timeoutSec;
  io.sys.advance((limit ?? 60) * 1000);
  if (onAdvance) await onAdvance();
  if (limit === undefined) io.err("hostctl: the command ran too long and was stopped\n");
  return 124;
}

// Accounts present on every simulated host. Scenarios may extend host.users
// and host.groups.
export const DEFAULT_USERS = {
  root: { uid: 0, gid: "root", home: "/root", shell: "/bin/bash", groups: ["root"] },
  daemon: { uid: 1, gid: "daemon", home: "/usr/sbin", shell: "/usr/sbin/nologin", groups: ["daemon"] },
  "www-data": { uid: 33, gid: "www-data", home: "/var/www", shell: "/usr/sbin/nologin", groups: ["www-data"] },
  syslog: { uid: 104, gid: "syslog", home: "/home/syslog", shell: "/usr/sbin/nologin", groups: ["syslog", "adm"] },
  sshd: { uid: 105, gid: "nogroup", home: "/run/sshd", shell: "/usr/sbin/nologin", groups: ["nogroup"] },
  postgres: { uid: 113, gid: "postgres", home: "/var/lib/postgresql", shell: "/bin/bash", groups: ["postgres", "ssl-cert"] },
  ops: { uid: 1000, gid: "ops", home: "/home/ops", shell: "/bin/bash", groups: ["ops", "adm", "sudo"] },
  nobody: { uid: 65534, gid: "nogroup", home: "/nonexistent", shell: "/usr/sbin/nologin", groups: ["nogroup"] },
};

export const DEFAULT_GROUPS = {
  root: 0,
  daemon: 1,
  adm: 4,
  sudo: 27,
  "www-data": 33,
  syslog: 106,
  "ssl-cert": 110,
  postgres: 120,
  ops: 1000,
  nogroup: 65534,
};

export function userInfo(sys, name) {
  return sys.host.users?.[name] ?? DEFAULT_USERS[name] ?? null;
}

export function groupId(sys, name) {
  return sys.host.groups?.[name] ?? DEFAULT_GROUPS[name];
}

export function uidOf(sys, name) {
  return userInfo(sys, name)?.uid ?? 0;
}

export function gidOf(sys, name) {
  return groupId(sys, name) ?? userInfo(sys, name)?.uid ?? 0;
}

export function userByUid(sys, uid) {
  const all = { ...DEFAULT_USERS, ...(sys.host.users || {}) };
  return Object.keys(all).find((n) => all[n].uid === Number(uid)) ?? null;
}

export function groupByGid(sys, gid) {
  const all = { ...DEFAULT_GROUPS, ...(sys.host.groups || {}) };
  return Object.keys(all).find((n) => all[n] === Number(gid)) ?? null;
}

// Stable pseudo inode number for a path.
export function inodeOf(path) {
  let h = 2166136261;
  for (let i = 0; i < path.length; i++) h = Math.imul(h ^ path.charCodeAt(i), 16777619) >>> 0;
  return 131073 + (h % 3800000);
}

// Asks a yes/no question on stderr and reads the answer from stdin.
export async function confirm(io, question) {
  io.err(question);
  const line = await io.readLine();
  return line !== null && /^\s*y/i.test(line);
}
