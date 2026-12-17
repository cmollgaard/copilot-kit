// Helpers shared by the file commands: operand lookup, GNU-style quoting,
// mode strings, unit parsing and entry copies.
import { gidOf, uidOf } from "./cmdutil.mjs";
import { dirOf } from "./vfs.mjs";

export const COREUTILS = "9.4";

export function q(s) {
  s = String(s);
  if (!s.includes("'")) return `'${s}'`;
  return `"${s.replace(/(["\\$`])/g, "\\$1")}"`;
}

export function joinPath(dir, name) {
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

// Prints --help or --version output when requested. Returns an exit code or null.
export function helpVersion(io, args, name, usage, summary = "") {
  for (const a of args) {
    if (a === "--") break;
    if (a === "--help") {
      io.out(`Usage: ${name} ${usage}\n${summary ? summary + "\n" : ""}\nFull documentation <https://www.gnu.org/software/coreutils/${name}>\nor available locally via: info '(coreutils) ${name} invocation'\n`);
      return 0;
    }
    if (a === "--version") {
      io.out(`${name} (GNU coreutils) ${COREUTILS}\nCopyright (C) 2023 Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\n`);
      return 0;
    }
  }
  return null;
}

// Resolves an operand the way stat(2) would. Returns { path, st } or { path, error }.
export function lookup(io, name) {
  const fs = io.sys.fs;
  const path = io.abs(name);
  if (path !== "/") {
    const denied = fs.readError(dirOf(path), io.ctx);
    if (denied) return { path, error: denied };
  }
  const st = fs.stat(path);
  if (!st) {
    let a = dirOf(path);
    while (a !== "/" && !fs.get(a)) a = dirOf(a);
    const ae = fs.get(a);
    return { path, error: ae && !ae.d ? "Not a directory" : "No such file or directory" };
  }
  if (/\/\.?$/.test(name) && name !== "/" && st.type !== "dir") return { path, error: "Not a directory" };
  return { path, st };
}

export function modeStr(st) {
  const m = st.mode;
  let s = st.type === "dir" ? "d" : "-";
  const bits = "rwxrwxrwx";
  for (let i = 0; i < 9; i++) s += m & (1 << (8 - i)) ? bits[i] : "-";
  const a = s.split("");
  if (m & 0o4000) a[3] = m & 0o100 ? "s" : "S";
  if (m & 0o2000) a[6] = m & 0o010 ? "s" : "S";
  if (m & 0o1000) a[9] = m & 0o001 ? "t" : "T";
  return a.join("");
}

export function octal(mode, width = 4) {
  return (mode & 0o7777).toString(8).padStart(width, "0");
}

export function fileType(st) {
  if (st.type === "dir") return "directory";
  return st.size === 0 ? "regular empty file" : "regular file";
}

export function allocBytes(st) {
  if (st.type === "dir") return 4096;
  if (st.entry?.sparse) return 0;
  return Math.ceil(st.size / 4096) * 4096;
}

export function ids(io, st) {
  return { uid: uidOf(io.sys, st.owner), gid: gidOf(io.sys, st.group) };
}

export function linkCount(fs, path, st) {
  if (st.type !== "dir") return st.entry?.links ?? 1;
  let n = 2;
  for (const c of fs.children(path)) if (fs.isDir(path === "/" ? `/${c}` : `${path}/${c}`)) n++;
  return n;
}

// Parses a block-size spec ("K", "1M", "MB", "4096"). Returns { size, suffix } or null.
export function parseBlockSize(spec) {
  const m = /^(\d*)([KMGTPEZY]?)(iB|B)?$/i.exec(String(spec));
  if (!m || (!m[1] && !m[2])) return null;
  const pow = "KMGTPEZY".indexOf(m[2].toUpperCase()) + 1;
  const base = m[3] === "B" || m[3] === "b" ? 1000 : 1024;
  const size = (m[1] ? Number(m[1]) : 1) * base ** pow;
  if (!size) return null;
  return { size, suffix: m[1] ? "" : m[2].toUpperCase() + (m[3] === "B" ? "B" : "") };
}

// Parses a size operand such as "10M", "1.5G", "512", "4KiB" or "2KB". Returns bytes or NaN.
export function parseSizeArg(s) {
  const m = /^(\d+(?:\.\d+)?)([KMGTPE]?)(iB|B)?$/i.exec(String(s ?? "").trim());
  if (!m) return NaN;
  const pow = "KMGTPE".indexOf(m[2].toUpperCase()) + 1;
  if (m[3] && !m[2]) return NaN;
  const base = m[3] === "B" ? 1000 : 1024;
  return Math.round(Number(m[1]) * base ** pow);
}

export function natCmp(a, b) {
  const re = /(\d+)|(\D+)/g;
  const pa = String(a).match(re) || [];
  const pb = String(b).match(re) || [];
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const x = pa[i];
    const y = pb[i];
    if (/^\d/.test(x) && /^\d/.test(y)) {
      const d = Number(x) - Number(y);
      if (d) return d;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return pa.length - pb.length;
}

// Ensures a path has an explicit, mutable entry. Returns it or null.
export function explicitEntry(fs, path) {
  if (!fs.map[path]) {
    const e = fs.get(path);
    if (!e) return null;
    fs.map[path] = e.d ? { d: 1 } : { ...e };
    fs.changed();
  }
  return fs.map[path];
}

function clean(e) {
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e;
}

// Copies the file entry at src to dst (not a directory). On ENOSPC it leaves a
// partial file like a real copy would. Returns null or { error, kind }.
export function copyEntry(io, src, dst, { preserve = false, mode, effect = "copy" } = {}) {
  const fs = io.sys.fs;
  const sys = io.sys;
  const st = fs.stat(src);
  const prev = fs.map[dst];
  const werr = fs.writeError(dst, io.ctx);
  if (werr) return { error: werr, kind: "create" };
  const meta = preserve
    ? { m: st.mtime, o: io.root ? st.owner : io.user, g: io.root ? st.group : undefined, p: st.mode }
    : prev && !prev.d
      ? { m: sys.now(), o: prev.o, g: prev.g, p: prev.p }
      : { m: sys.now(), o: io.user, g: undefined, p: st.mode & ~0o022 };
  if (mode !== undefined) meta.p = mode;
  const size = st.size;
  const prevSize = prev && !prev.d ? fs.size(prev) : 0;
  if (fs.spaceError(dst, size - prevSize)) {
    const mount = fs.mountFor(dst);
    const room = Math.max(0, fs.free(mount) + Math.ceil(prevSize / 4096) * 4096);
    fs.map[dst] = clean({ s: Math.floor(room / 4096) * 4096, partial: true, ...meta });
    fs.changed();
    sys.effect(`write:${dst}`);
    sys.hook("onWrite", dst);
    return { error: "No space left on device", kind: "write" };
  }
  fs.map[dst] = clean({ ...st.entry, ...meta });
  delete fs.map[dst].implicit;
  fs.changed();
  sys.effect(`${effect}:${src}->${dst}`);
  sys.hook("onWrite", dst);
  return null;
}

export function backupName(path, { numbered = false, suffix = "~", fs } = {}) {
  if (!numbered) return path + suffix;
  let n = 1;
  while (fs.get(`${path}.~${n}~`)) n++;
  return `${path}.~${n}~`;
}
