// In-memory filesystem for one simulated host. Entries live in host.fs as
// { c: text } files, { s: bytes } sized files, or { d: 1 } directories, with
// optional m (mtime ms), o (owner) and p (mode).
import { globToRegex } from "./shell.mjs";

export const KB = 1024;
export const MB = 1024 * KB;
export const GB = 1024 * MB;
export const TB = 1024 * GB;

const IMPLICIT_DIR = Object.freeze({ d: 1, implicit: true });
const DEFAULT_WRITABLE = {
  ops: ["/home/ops", "/tmp", "/var/tmp"],
  postgres: ["/var/lib/postgresql", "/tmp", "/var/run/postgresql", "/var/log/postgresql"],
  www: ["/tmp"],
};

// Content fields: dropped when a file is overwritten, carried by blobs.
export const CONTENT_FIELDS = ["c", "s", "gz", "orig", "origS", "gzName", "gzTime", "comp", "complete", "tarList", "tarBytes", "ftype", "mime", "ratio", "sparse", "partial"];

// Compressed or archive data passed through pipes and redirects. The gzip
// magic bytes come first so that the text looks binary to readers.
export const BLOB_MAGIC = "\x1f\x8b\x08\x00\x00\x00\x00\x00\x00\x03HSB1:";

export function encodeBlob(entry) {
  const keep = {};
  for (const k of [...CONTENT_FIELDS, "tags"]) if (entry[k] !== undefined) keep[k] = entry[k];
  return BLOB_MAGIC + Buffer.from(JSON.stringify(keep)).toString("base64") + "\n";
}

export function decodeBlob(text) {
  if (typeof text !== "string" || !text.startsWith(BLOB_MAGIC)) return null;
  try {
    return JSON.parse(Buffer.from(text.slice(BLOB_MAGIC.length).trim(), "base64").toString("utf8"));
  } catch {
    return null;
  }
}

export function normPath(p) {
  const parts = [];
  for (const seg of String(p).split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  return "/" + parts.join("/");
}

export function dirOf(p) {
  const n = normPath(p);
  const i = n.lastIndexOf("/");
  return i <= 0 ? "/" : n.slice(0, i);
}

export function baseOf(p) {
  const n = normPath(p);
  return n.slice(n.lastIndexOf("/") + 1) || "/";
}

export function human(bytes, si = false) {
  const base = si ? 1000 : 1024;
  if (bytes < base) return String(Math.ceil(bytes));
  const units = si ? ["k", "M", "G", "T", "P"] : ["K", "M", "G", "T", "P"];
  let v = bytes;
  let u = -1;
  do {
    v /= base;
    u++;
  } while (v >= base && u < units.length - 1);
  if (v < 10) {
    const r = Math.ceil(v * 10) / 10;
    return r >= 10 ? `10${units[u]}` : `${r.toFixed(1)}${units[u]}`;
  }
  const r = Math.ceil(v);
  if (r >= base && u < units.length - 1) return `1.0${units[u + 1]}`;
  return `${r}${units[u]}`;
}

export function parseSize(s) {
  const m = /^(\d+(?:\.\d+)?)\s*([kKmMgGtTpP]?)(i?[bB]?)$/.exec(String(s).trim());
  if (!m) return NaN;
  const mult = { "": 1, k: KB, m: MB, g: GB, t: TB, p: TB * 1024 }[m[2].toLowerCase()];
  return Math.round(Number(m[1]) * mult);
}

export class VFS {
  constructor(sys) {
    this.sys = sys;
    this.map = sys.host.fs;
    this._index = null;
    this._usage = null;
  }

  changed() {
    this._index = null;
    this._usage = null;
  }

  index() {
    if (this._index) return this._index;
    const kids = new Map();
    for (const p of Object.keys(this.map)) {
      let cur = p;
      while (cur !== "/") {
        const d = dirOf(cur);
        const name = cur.slice(d === "/" ? 1 : d.length + 1);
        let s = kids.get(d);
        if (!s) kids.set(d, (s = new Set()));
        if (s.has(name)) break;
        s.add(name);
        cur = d;
      }
    }
    this._index = kids;
    return kids;
  }

  get(path) {
    const e = this.map[path];
    if (e) return e;
    if (path === "/" || this.index().has(path)) return IMPLICIT_DIR;
    return undefined;
  }

  exists(path) {
    return !!this.get(path);
  }

  isDir(path) {
    const e = this.get(path);
    return !!e && !!e.d;
  }

  children(path) {
    return [...(this.index().get(path) || [])].sort();
  }

  size(e) {
    if (!e) return 0;
    if (e.d) return 4096;
    if (e.s !== undefined) return e.s;
    return Buffer.byteLength(e.c ?? "", "utf8");
  }

  defaultMtime() {
    return this.sys.state.epoch - 41 * 86400000;
  }

  stat(path) {
    const e = this.get(path);
    if (!e) return null;
    const owner = e.o ?? this.inheritedOwner(path);
    return {
      type: e.d ? "dir" : "file",
      size: this.size(e),
      mtime: e.m ?? this.defaultMtime(),
      owner,
      group: e.g ?? owner,
      mode: e.p ?? (e.d ? 0o755 : 0o644),
      entry: e,
    };
  }

  inheritedOwner(path) {
    let cur = path;
    while (cur !== "/") {
      cur = dirOf(cur);
      const e = this.map[cur];
      if (e && e.o) return e.o;
    }
    return "root";
  }

  readError(path, ctx) {
    if (ctx.user === "root") return null;
    for (const r of this.sys.host.restrict || []) {
      if ((path === r.path || path.startsWith(r.path + "/")) && !r.users.includes(ctx.user)) return "Permission denied";
    }
    return null;
  }

  canModify(path, ctx) {
    if (ctx.user === "root") return null;
    const allowed = this.sys.host.writable?.[ctx.user] ?? DEFAULT_WRITABLE[ctx.user] ?? ["/tmp"];
    if (!allowed.some((a) => path === a || path.startsWith(a + "/"))) return "Permission denied";
    return this.readError(path, ctx);
  }

  writeError(path, ctx) {
    const e = this.get(path);
    if (e && e.d) return "Is a directory";
    const pe = this.get(dirOf(path));
    if (!pe) return "No such file or directory";
    if (!pe.d) return "Not a directory";
    return this.canModify(path, ctx);
  }

  read(path, ctx) {
    const e = this.get(path);
    if (!e) {
      const denied = this.readError(dirOf(path), ctx);
      return { error: denied || "No such file or directory" };
    }
    const err = this.readError(path, ctx);
    if (err) return { error: err };
    if (e.d) return { error: "Is a directory", dir: true };
    this.sys.noteRead(path);
    if (e.c === undefined || e.gz) return { text: "", binary: true, entry: e };
    return { text: e.c, entry: e };
  }

  // Text a reader sees when a binary entry is piped or redirected.
  streamText(entry) {
    return entry && (entry.gz || entry.tarList) ? encodeBlob(entry) : "";
  }

  mountFor(path) {
    let best = null;
    for (const m of this.sys.host.mounts || []) {
      if (path === m.mount || path.startsWith(m.mount === "/" ? "/" : m.mount + "/")) {
        if (!best || m.mount.length > best.mount.length) best = m;
      }
    }
    return best;
  }

  usage() {
    if (this._usage) return this._usage;
    const used = new Map();
    for (const m of this.sys.host.mounts || []) used.set(m.mount, m.fixedUsed ?? 0);
    for (const [p, e] of Object.entries(this.map)) {
      if (e.d) continue;
      const m = this.mountFor(p);
      if (m) used.set(m.mount, used.get(m.mount) + Math.ceil(this.size(e) / 4096) * 4096);
    }
    this._usage = used;
    return used;
  }

  free(mount) {
    return Math.max(0, mount.size - (this.usage().get(mount.mount) ?? 0));
  }

  spaceError(path, delta) {
    if (delta <= 0) return null;
    const m = this.mountFor(path);
    if (m && delta > this.free(m)) return "No space left on device";
    return null;
  }

  write(path, text, ctx, { append = false, effect = true } = {}) {
    const prev = this.map[path];
    const sizedAppend = append && prev && !prev.d && prev.c === undefined && prev.s !== undefined && !prev.gz && !prev.tarList;
    const old = prev && prev.c !== undefined && !prev.gz ? prev.c : "";
    const content = append ? old + text : text;
    const blob = append ? null : decodeBlob(content);
    const body = sizedAppend ? { s: prev.s + Buffer.byteLength(text), ratio: prev.ratio } : blob ?? { c: content };
    const err = this.spaceError(path, this.size(body) - (prev ? this.size(prev) : 0));
    if (err) return err;
    const next = { ...(prev && !prev.d ? prev : {}) };
    for (const k of CONTENT_FIELDS) delete next[k];
    Object.assign(next, body, { m: this.sys.now() });
    if (!prev) next.o = ctx.user === "ops" && !path.startsWith("/home/ops") && !path.startsWith("/tmp") ? "root" : ctx.user;
    this.map[path] = next;
    this.changed();
    if (effect) this.sys.effect(`${append ? "append" : "write"}:${path}`);
    this.sys.hook("onWrite", path);
    return null;
  }

  mkdir(path, ctx, { parents = false } = {}) {
    if (this.get(path)) return parents && this.isDir(path) ? null : "File exists";
    if (!this.get(dirOf(path))) {
      if (!parents) return "No such file or directory";
      const err = this.mkdir(dirOf(path), ctx, { parents });
      if (err) return err;
    }
    const err = this.canModify(path, ctx);
    if (err) return err;
    this.map[path] = { d: 1, m: this.sys.now(), o: ctx.user };
    this.changed();
    this.sys.effect(`mkdir:${path}`);
    return null;
  }

  remove(path, ctx, { recursive = false, dirOk = false } = {}) {
    const e = this.get(path);
    if (!e) return "No such file or directory";
    const err = this.canModify(path, ctx);
    if (err) return err;
    if (e.d) {
      if (!recursive && !dirOk) return "Is a directory";
      const prefix = path === "/" ? "/" : path + "/";
      const doomed = Object.keys(this.map).filter((p) => p.startsWith(prefix));
      if (!recursive && doomed.length) return "Directory not empty";
      this.keepParent(path);
      for (const p of doomed) {
        const ent = this.map[p];
        delete this.map[p];
        if (!ent.d) this.sys.hook("onRemove", p, ent);
      }
      delete this.map[path];
      this.sys.effect(`rmdir:${path}:${doomed.length}`);
    } else {
      this.keepParent(path);
      delete this.map[path];
      this.sys.effect(`rm:${path}`);
      this.sys.hook("onRemove", path, e);
    }
    this.changed();
    return null;
  }

  // Removing the last child of an implicit directory must leave the directory behind.
  keepParent(path) {
    const parent = dirOf(path);
    if (parent !== "/" && !this.map[parent]) this.map[parent] = { d: 1, m: this.sys.now() };
  }

  copy(src, dst, ctx, { recursive = false, preserve = false } = {}) {
    const e = this.get(src);
    if (!e) return { error: "No such file or directory", which: "src" };
    const rerr = this.readError(src, ctx);
    if (rerr) return { error: rerr, which: "src" };
    if (this.isDir(dst)) dst = normPath(`${dst}/${baseOf(src)}`);
    if (src === dst) return { error: "same file", which: "same" };
    if (e.d) {
      if (!recursive) return { error: "omitting directory", which: "dir" };
      const prefix = src + "/";
      const items = Object.entries(this.map).filter(([p]) => p.startsWith(prefix));
      const total = items.reduce((n, [, v]) => n + this.size(v), 0);
      const serr = this.spaceError(dst, total) || this.canModify(dst, ctx);
      if (serr) return { error: serr, which: "dst" };
      this.map[dst] = { d: 1, m: preserve ? e.m : this.sys.now(), o: preserve ? e.o : ctx.user };
      for (const [p, v] of items) {
        const np = dst + p.slice(src.length);
        this.map[np] = { ...v, m: preserve ? v.m : this.sys.now(), o: preserve ? v.o : ctx.user };
      }
      this.changed();
      this.sys.effect(`copy:${src}->${dst}`);
      return { dst };
    }
    const werr = this.writeError(dst, ctx);
    if (werr) return { error: werr, which: "dst" };
    const prev = this.map[dst];
    const serr = this.spaceError(dst, this.size(e) - (prev ? this.size(prev) : 0));
    if (serr) return { error: serr, which: "dst" };
    this.map[dst] = { ...e, m: preserve ? e.m : this.sys.now(), o: preserve ? e.o ?? this.inheritedOwner(src) : ctx.user };
    this.changed();
    this.sys.effect(`copy:${src}->${dst}`);
    this.sys.hook("onWrite", dst);
    return { dst };
  }

  move(src, dst, ctx) {
    const e = this.get(src);
    if (!e) return { error: "No such file or directory", which: "src" };
    if (this.isDir(dst)) dst = normPath(`${dst}/${baseOf(src)}`);
    if (src === dst) return { dst };
    const err = this.canModify(src, ctx) || this.canModify(dst, ctx);
    if (err) return { error: err, which: "dst" };
    if (!this.get(dirOf(dst))) return { error: "No such file or directory", which: "dst" };
    const crossMount = this.mountFor(src) !== this.mountFor(dst);
    const prefix = src + "/";
    const items = Object.entries(this.map).filter(([p]) => p === src || p.startsWith(prefix));
    if (crossMount) {
      const total = items.reduce((n, [, v]) => n + this.size(v), 0);
      const serr = this.spaceError(dst, total);
      if (serr) return { error: serr, which: "dst" };
    }
    this.keepParent(src);
    for (const [p, v] of items) {
      delete this.map[p];
      this.map[dst + p.slice(src.length)] = v;
      if (!v.d) this.sys.hook("onRemove", p, v);
    }
    if (!items.length && e.d) this.map[dst] = { d: 1, m: this.sys.now() };
    this.changed();
    this.sys.effect(`mv:${src}->${dst}`);
    this.sys.hook("onWrite", dst);
    return { dst };
  }

  glob(pattern, ctx) {
    const absolute = pattern.startsWith("/");
    const base = absolute ? "/" : ctx.st.cwd;
    const segs = pattern.split("/").filter((s) => s !== "");
    let cands = [base];
    for (const seg of segs) {
      const next = [];
      for (const dir of cands) {
        if (seg === "." || seg === "..") {
          next.push(normPath(`${dir}/${seg}`));
          continue;
        }
        if (!/[*?[]/.test(seg)) {
          const p = normPath(`${dir}/${seg.replace(/\\(.)/g, "$1")}`);
          if (this.get(p)) next.push(p);
          continue;
        }
        if (!this.isDir(dir) || this.readError(dir, ctx)) continue;
        const re = globToRegex(seg);
        for (const name of this.children(dir)) {
          if (name.startsWith(".") && !seg.startsWith(".")) continue;
          if (re.test(name)) next.push(normPath(`${dir}/${name}`));
        }
      }
      cands = next;
    }
    if (pattern.endsWith("/")) cands = cands.filter((p) => this.isDir(p)).map((p) => p + "/");
    let out = cands;
    if (!absolute) {
      const pre = base === "/" ? "/" : base + "/";
      out = cands.map((p) => (p.startsWith(pre) ? p.slice(pre.length) : p));
      if (pattern.startsWith("./")) out = out.map((p) => "./" + p);
    }
    return out.sort();
  }

  walk(path, fn, depth = 0) {
    fn(path, depth);
    if (!this.isDir(path)) return;
    for (const name of this.children(path)) this.walk(path === "/" ? `/${name}` : `${path}/${name}`, fn, depth + 1);
  }
}
