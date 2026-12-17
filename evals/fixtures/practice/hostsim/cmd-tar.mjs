// GNU tar over the simulated filesystem: create, list, extract, append,
// update, diff, concatenate and delete. An archive entry carries
// { tarList: members, tarBytes, s, complete } plus compression fields.
import { CmdError } from "./cmdutil.mjs";
import { globToRegex } from "./shell.mjs";
import { strftime } from "./text.mjs";
import { CONTENT_FIELDS, decodeBlob, dirOf, encodeBlob, normPath } from "./vfs.mjs";
import { modeStr } from "./fsutil.mjs";
import { compressEntry, deflatedSize } from "./cmd-gzip.mjs";

const TRY = "Try 'tar --help' or 'tar --usage' for more information.";
const FATAL = "tar: Error is not recoverable: exiting now";
const FAILED = "tar: Exiting with failure status due to previous errors";
const VERSION = "tar (GNU tar) 1.35\nCopyright (C) 2023 Free Software Foundation, Inc.\nLicense GPLv3+: GNU GPL version 3 or later <https://gnu.org/licenses/gpl.html>.\nThis is free software: you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by John Gilmore and Jay Fenlason.\n";
const HELP = `Usage: tar [OPTION...] [FILE]...
GNU 'tar' saves many files together into a single tape or disk archive, and can
restore individual files from the archive.

Examples:
  tar -cf archive.tar foo bar  # Create archive.tar from files foo and bar.
  tar -tvf archive.tar         # List all files in archive.tar verbosely.
  tar -xf archive.tar          # Extract all files from archive.tar.

 Main operation mode:
  -A, --catenate, --concatenate   append tar files to an archive
  -c, --create               create a new archive
  -d, --diff, --compare      find differences between archive and file system
      --delete               delete from the archive (not on mag tapes!)
  -r, --append               append files to the end of an archive
  -t, --list                 list the contents of an archive
  -u, --update               only append files newer than copy in archive
  -x, --extract, --get       extract files from an archive

Report bugs to <bug-tar@gnu.org>.
`;
const MODES = new Set(["c", "x", "t", "r", "u", "d", "A", "delete"]);
const SHORT_ARG = new Set([..."fCTXbINgKFLVH"]);
const SHORT_FLAG = new Set([..."cxtrudAzjJZavkOPphwWmSUBiGsMnol"]);
const LONG = {
  create: ["c"], extract: ["x"], get: ["x"], list: ["t"], append: ["r"], update: ["u"], diff: ["d"], compare: ["d"],
  delete: ["delete"], concatenate: ["A"], catenate: ["A"], file: ["f", 1], directory: ["C", 1], "files-from": ["T", 1],
  "exclude-from": ["X", 1], exclude: ["exclude", 1], gzip: ["z"], gunzip: ["z"], ungzip: ["z"], bzip2: ["j"], xz: ["J"],
  lzma: ["J"], zstd: ["zstd"], compress: ["Z"], uncompress: ["Z"], "auto-compress": ["a"], "no-auto-compress": [],
  "use-compress-program": ["I", 1], verbose: ["v"], "to-stdout": ["O"], "keep-old-files": ["k"], "skip-old-files": ["skipOld"],
  "keep-newer-files": ["keepNewer"], overwrite: [], "remove-files": ["removeFiles"], "absolute-names": ["P"],
  "preserve-permissions": ["p"], "same-permissions": ["p"], "same-owner": [], "no-same-owner": ["noSameOwner"],
  "no-same-permissions": [], "numeric-owner": ["numeric"], "one-file-system": ["oneFs"], totals: ["totals", 2],
  "no-recursion": ["noRecursion"], recursion: [], dereference: ["h"], "ignore-failed-read": [], "strip-components": ["strip", 1],
  wildcards: ["wildcards"], "no-wildcards": [], anchored: [], "no-anchored": [], "wildcards-match-slash": [],
  "no-wildcards-match-slash": [], "ignore-case": [], "no-ignore-case": [], "exclude-vcs": ["excludeVcs"],
  "exclude-vcs-ignores": [], "exclude-caches": [], "exclude-caches-all": [], "exclude-backups": [], warning: [null, 1],
  checkpoint: [null, 2], "checkpoint-action": [null, 1], sort: [null, 1], owner: ["owner", 1], group: ["group", 1],
  mode: [null, 1], mtime: [null, 1], transform: [null, 1], xform: [null, 1], null: [], "no-null": [], "unlink-first": ["U"],
  "recursive-unlink": [], touch: ["m"], "no-overwrite-dir": [], "overwrite-dir": [], acls: [], xattrs: [], selinux: [],
  "no-acls": [], "no-xattrs": [], "no-selinux": [], format: ["H", 1], posix: [], "old-archive": [], portability: [],
  label: ["V", 1], "listed-incremental": ["g", 1], incremental: ["G"], sparse: ["S"], "ignore-zeros": ["i"],
  "preserve-order": ["s"], "same-order": ["s"], verify: ["W"], interactive: ["w"], confirmation: ["w"], "full-time": ["fullTime"],
  utc: [], "show-transformed-names": [], "show-stored-names": [], "index-file": [null, 1], "blocking-factor": ["b", 1],
  "record-size": [null, 1], "force-local": [], "rsh-command": [null, 1], "check-links": ["l"], seek: ["n"], "no-seek": [],
  occurrence: [null, 2], "one-top-level": [null, 2], "delay-directory-restore": [], "no-delay-directory-restore": [],
  "atime-preserve": [null, 2], "quoting-style": [null, 1], help: ["help"], usage: ["usage"], version: ["version"],
};
const COMP_FLAG = { gzip: "-z", bzip2: "-j", xz: "-J", zstd: "--zstd", compress: "-Z" };
const COMP_FACTOR = { gzip: 1, bzip2: 0.9, xz: 0.8, zstd: 0.95, compress: 1.3 };
const NOT_FORMAT = {
  gzip: "gzip: stdin: not in gzip format\ntar: Child returned status 1",
  bzip2: "bzip2: (stdin) is not a bzip2 file.\ntar: Child returned status 2",
  xz: "xz: (stdin): File format not recognized\ntar: Child returned status 1",
  zstd: "zstd: /*stdin*\\: unsupported format\ntar: Child returned status 1",
  compress: "gzip: stdin: not in gzip format\ntar: Child returned status 1",
};

const alloc = (e) => (e && !e.d ? Math.ceil((e.s ?? Buffer.byteLength(e.c ?? "")) / 4096) * 4096 : 0);
const display = (m) => (m.t === "d" ? m.n.replace(/\/?$/, "/") : m.n);
const clean = (e) => {
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  return e;
};

function parseTar(argv) {
  let list = [...argv];
  if (list.length && list[0] && !list[0].startsWith("-")) {
    const queue = list.slice(1);
    const out = [];
    for (const ch of list[0]) {
      if (SHORT_ARG.has(ch)) {
        if (!queue.length) throw new CmdError(`tar: option requires an argument -- '${ch}'\n${TRY}`, 2);
        out.push(`-${ch}`, queue.shift());
      } else out.push(`-${ch}`);
    }
    list = [...out, ...queue];
  }
  const o = { modes: [], ops: [], excludes: [], v: 0 };
  let dir = null;
  const set = (key, val) => {
    if (!key) return;
    if (MODES.has(key)) {
      if (!o.modes.includes(key)) o.modes.push(key);
    } else if (key === "C") {
      dir = val.startsWith("/") || !dir ? val : `${dir}/${val}`;
      o.lastDir = dir;
    } else if (key === "exclude") o.excludes.push(val);
    else if (key === "X") (o.excludeFrom ||= []).push(val);
    else if (key === "T") o.ops.push({ filesFrom: val, dir });
    else if (key === "v") o.v++;
    else o[key] = val;
  };
  let noMore = false;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (noMore || a === "-" || !a.startsWith("-")) {
      o.ops.push({ name: a, dir });
      continue;
    }
    if (a === "--") {
      noMore = true;
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const nm = eq < 0 ? a.slice(2) : a.slice(2, eq);
      let spec = LONG[nm];
      if (!spec) {
        const cands = Object.keys(LONG).filter((k) => k.startsWith(nm));
        if (!cands.length) throw new CmdError(`tar: unrecognized option '${a}'\n${TRY}`, 2);
        if (new Set(cands.map((k) => JSON.stringify(LONG[k]))).size > 1) {
          throw new CmdError(`tar: option '--${nm}' is ambiguous; possibilities:${cands.map((c) => ` '--${c}'`).join("")}\n${TRY}`, 2);
        }
        spec = LONG[cands[0]];
      }
      const [key, kind = 0] = spec;
      let val = true;
      if (kind === 1) {
        if (eq >= 0) val = a.slice(eq + 1);
        else if (i + 1 < list.length) val = list[++i];
        else throw new CmdError(`tar: option '--${nm}' requires an argument\n${TRY}`, 2);
      } else if (eq >= 0) {
        if (kind === 0) throw new CmdError(`tar: option '--${nm}' doesn't allow an argument\n${TRY}`, 2);
        val = a.slice(eq + 1);
      }
      set(key, val);
      continue;
    }
    for (let j = 1; j < a.length; j++) {
      const ch = a[j];
      if (SHORT_ARG.has(ch)) {
        let val;
        if (j + 1 < a.length) val = a.slice(j + 1);
        else if (i + 1 < list.length) val = list[++i];
        else throw new CmdError(`tar: option requires an argument -- '${ch}'\n${TRY}`, 2);
        set(ch, val);
        break;
      }
      if (!SHORT_FLAG.has(ch)) throw new CmdError(`tar: invalid option -- '${ch}'\n${TRY}`, 2);
      set(ch, true);
    }
  }
  return o;
}

class Tar {
  constructor(io, o, mode) {
    this.io = io;
    this.o = o;
    this.mode = mode;
    this.fs = io.sys.fs;
    this.sys = io.sys;
    this.errors = false;
    this.ugsw = 19;
    this.archive = o.f ?? "-";
    this.toStdout = this.archive === "-";
    this.path = this.toStdout ? null : io.abs(this.archive);
    this.excl = o.excludes.map((p) => globToRegex(p, { slash: true }));
  }

  compFlag() {
    const o = this.o;
    if (o.z) return "gzip";
    if (o.j) return "bzip2";
    if (o.J) return "xz";
    if (o.zstd) return "zstd";
    if (o.Z) return "compress";
    if (o.I) {
      const p = String(o.I);
      return /zstd/.test(p) ? "zstd" : /xz|lzma/.test(p) ? "xz" : /bzip2/.test(p) ? "bzip2" : "gzip";
    }
    if (o.a && !this.toStdout) {
      const n = this.archive.toLowerCase();
      if (/\.(tgz|taz|gz)$/.test(n)) return "gzip";
      if (/\.(tbz2?|tbz|bz2)$/.test(n)) return "bzip2";
      if (/\.(txz|tlz|xz|lzma)$/.test(n)) return "xz";
      if (/\.(tzst|zst)$/.test(n)) return "zstd";
    }
    return null;
  }

  say(text, toErr = false) {
    if (toErr) this.io.err(text);
    else this.io.out(text);
  }

  verbose(m) {
    if (!this.o.v) return;
    const line = this.o.v > 1 || this.mode === "t" ? this.long(m) : display(m);
    this.say(line + "\n", (this.toStdout && "cru".includes(this.mode)) || (this.o.O && this.mode === "x"));
  }

  long(m) {
    const mode = modeStr({ type: m.t === "d" ? "dir" : "file", mode: m.p ?? (m.t === "d" ? 0o755 : 0o644) });
    const owner = m.o ?? "root";
    const ug = `${owner}/${m.g ?? owner}`;
    const sz = String(m.t === "d" ? 0 : m.size ?? 0);
    if (ug.length + 1 + sz.length > this.ugsw) this.ugsw = ug.length + 1 + sz.length;
    const date = strftime(this.o.fullTime ? "%Y-%m-%d %H:%M:%S" : "%Y-%m-%d %H:%M", m.m ?? 0);
    return `${mode} ${ug} ${sz.padStart(this.ugsw - ug.length - 1)} ${date} ${display(m)}`;
  }

  excluded(mname, abs) {
    if (this.o.excludeVcs && /(^|\/)(\.git|\.svn|\.hg|\.bzr|CVS)(\/|$)/.test(mname)) return true;
    if (!this.excl.length) return false;
    const parts = mname.replace(/^\.\//, "").split("/");
    const names = [mname, abs];
    for (let k = 0; k < parts.length; k++) names.push(parts.slice(k).join("/"));
    return this.excl.some((re) => names.some((n) => re.test(n)));
  }

  async readArchive() {
    const { io, fs } = this;
    let e;
    if (this.toStdout) {
      const text = await io.stdin();
      e = decodeBlob(text);
      if (!e) {
        if (!text) return { members: [], complete: true };
        io.err(`tar: This does not look like a tar archive\ntar: Skipping to next header\n${FAILED}\n`);
        return null;
      }
      if (e.comp && !this.compFlag()) {
        io.err(`tar: Archive is compressed. Use ${COMP_FLAG[e.comp]} option\n${FATAL}\n`);
        return null;
      }
    } else {
      const r = fs.read(this.path, io.ctx);
      if (r.error === "Is a directory") {
        io.err(`tar: ${this.archive}: Cannot read: Is a directory\ntar: At beginning of tape, quitting now\n${FATAL}\n`);
        return null;
      }
      if (r.error) {
        io.err(`tar: ${this.archive}: Cannot open: ${r.error}\n${FATAL}\n`);
        return null;
      }
      e = r.entry;
    }
    const want = this.compFlag();
    if (want && want !== (e.comp ?? null)) {
      io.err(`${NOT_FORMAT[want]}\n${FATAL}\n`);
      return null;
    }
    if (!e.tarList) {
      if (!e.comp && e.c === "") return { members: [], complete: true };
      io.err(`tar: This does not look like a tar archive\ntar: Skipping to next header\n${FAILED}\n`);
      return null;
    }
    return { members: e.tarList, complete: e.complete !== false && !e.partial, comp: e.comp, entry: e };
  }

  memberNames() {
    const names = [];
    let warned = false;
    for (const op of this.o.ops) {
      if (op.name === undefined) continue;
      let n = op.name.replace(/\/+/g, "/");
      if (!this.o.P && n.startsWith("/")) {
        n = n.replace(/^\/+/, "");
        if (!warned) this.io.err("tar: Removing leading `/' from member names\n");
        warned = true;
      }
      n = n.replace(/\/$/, "");
      const wild = this.o.wildcards && /[*?[]/.test(n);
      names.push({ name: op.name, n, dir: op.dir, re: wild ? globToRegex(n, { slash: true }) : null });
    }
    return names;
  }

  select(members) {
    const names = this.memberNames();
    if (!names.length) return { list: members.map((m) => [m, null]), unmatched: [] };
    const hits = new Set();
    const list = [];
    for (const m of members) {
      const mn = m.n.replace(/\/$/, "");
      const k = names.findIndex((x) => (x.re ? x.re.test(mn) || mn.split("/").some((_, i, a) => x.re.test(a.slice(0, i + 1).join("/"))) : mn === x.n || mn.startsWith(x.n + "/") || mn.replace(/^\.\//, "") === x.n.replace(/^\.\//, "")));
      if (k >= 0) {
        hits.add(k);
        list.push([m, names[k]]);
      }
    }
    return { list, unmatched: names.filter((_, k) => !hits.has(k)) };
  }

  finish(a, unmatched, code = 0) {
    const { io } = this;
    for (const u of unmatched) {
      io.err(`tar: ${u.n}: Not found in archive\n`);
      if (/[*?[]/.test(u.n) && !this.o.wildcards) io.err("tar: Pattern matching characters used in file names\ntar: Use --wildcards to enable pattern matching, or --no-wildcards to suppress this warning\n");
    }
    if (!a.complete) {
      if (a.comp === "gzip") io.err("gzip: stdin: unexpected end of file\ntar: Unexpected EOF in archive\n");
      io.err(`tar: Unexpected EOF in archive\n${FATAL}\n`);
      return 2;
    }
    if (unmatched.length || this.errors) {
      io.err(`${FAILED}\n`);
      return 2;
    }
    return code;
  }

  collect(abs, mname, out, mount) {
    const { fs, io, o } = this;
    if (this.excluded(mname, abs)) return;
    if (this.path && abs === this.path) {
      io.err(`tar: ${mname}: file is the archive; not dumped\n`);
      return;
    }
    const st = fs.stat(abs);
    if (!st) return;
    const mem = { n: mname, t: st.type === "dir" ? "d" : "f", m: st.mtime, o: st.owner, g: st.group, p: st.mode };
    if (st.type === "dir") {
      out.push([mem, abs]);
      this.verbose(mem);
      const denied = fs.readError(abs, io.ctx);
      if (denied) {
        io.err(`tar: ${mname}: Cannot open: ${denied}\n`);
        this.errors = true;
        return;
      }
      if (o.noRecursion) return;
      for (const n of fs.children(abs)) {
        const ca = abs === "/" ? `/${n}` : `${abs}/${n}`;
        const cn = mname === "." ? `./${n}` : mname === "/" ? `/${n}` : `${mname}/${n}`;
        if (o.oneFs && fs.isDir(ca) && (fs.mountFor(ca)?.mount ?? "/") !== mount) {
          io.err(`tar: ${cn}: file is on a different filesystem; not dumped\n`);
          continue;
        }
        this.collect(ca, cn, out, mount);
      }
      return;
    }
    const r = fs.read(abs, io.ctx);
    if (r.error) {
      io.err(`tar: ${mname}: Cannot open: ${r.error}\n`);
      this.errors = true;
      return;
    }
    mem.size = st.size;
    for (const k of CONTENT_FIELDS) if (st.entry[k] !== undefined) mem[k] = st.entry[k];
    if (st.entry.tags) mem.tags = st.entry.tags;
    out.push([mem, abs]);
    this.verbose(mem);
  }

  async gather() {
    const { io, fs, o } = this;
    const items = [];
    const covered = [];
    let warned = false;
    for (const op of o.ops) {
      let names = [op.name];
      if (op.filesFrom !== undefined) {
        const r = op.filesFrom === "-" ? { text: await io.stdin() } : fs.read(io.abs(op.filesFrom), io.ctx);
        if (r.error) {
          io.err(`tar: ${op.filesFrom}: Cannot open: ${r.error}\n${FATAL}\n`);
          return null;
        }
        names = r.text.split("\n").filter(Boolean);
      }
      const base = op.dir ? io.abs(op.dir) : io.cwd;
      if (op.dir && !fs.isDir(base)) {
        io.err(`tar: ${op.dir}: Cannot open: ${fs.get(base) ? "Not a directory" : "No such file or directory"}\n${FATAL}\n`);
        return null;
      }
      for (const name of names) {
        const abs = normPath(name.startsWith("/") ? name : `${base}/${name}`);
        let mname = name.replace(/\/+/g, "/");
        if (!o.P && mname.startsWith("/")) {
          mname = mname.replace(/^\/+/, "") || ".";
          if (!warned) io.err("tar: Removing leading `/' from member names\n");
          warned = true;
        }
        if (mname.length > 1) mname = mname.replace(/\/$/, "");
        const denied = abs === "/" ? null : fs.readError(dirOf(abs), io.ctx);
        if (denied || !fs.get(abs)) {
          io.err(`tar: ${name}: Cannot stat: ${denied || "No such file or directory"}\n`);
          this.errors = true;
          continue;
        }
        covered.push(abs);
        this.collect(abs, mname, items, fs.mountFor(abs)?.mount ?? "/");
      }
    }
    return { items, covered };
  }

  build(members, comp) {
    let raw = 1024;
    for (const m of members) raw += 512 + (m.t === "f" ? Math.ceil((m.size ?? 0) / 512) * 512 : 0) + (m.n.length > 99 ? 1024 : 0);
    raw = Math.ceil(raw / 10240) * 10240;
    const plain = { tarList: members, tarBytes: raw, s: raw, complete: true };
    if (!comp) return plain;
    if (comp === "gzip") return compressEntry(plain, this.path ?? "-");
    return { ...plain, comp, s: Math.ceil(deflatedSize(plain, this.path ?? "-") * COMP_FACTOR[comp]), orig: raw, origS: raw };
  }

  store(entry, covered) {
    const { io, fs, sys } = this;
    if (this.toStdout) {
      io.out(encodeBlob(entry));
      return 0;
    }
    const prev = fs.map[this.path];
    const meta = { m: sys.now(), o: prev?.o ?? io.user, g: prev?.g, p: prev?.p ?? 0o644 };
    const mount = fs.mountFor(this.path);
    const room = mount ? fs.free(mount) + alloc(prev) : Infinity;
    if (Math.ceil(entry.s / 4096) * 4096 > room) {
      const kept = Math.floor(room / 4096) * 4096;
      const count = Math.floor(entry.tarList.length * (kept / entry.s));
      fs.map[this.path] = clean({ ...meta, ...entry, s: kept, tarList: entry.tarList.slice(0, count), complete: false, partial: true });
      fs.changed();
      sys.effect(`write:${this.path}`);
      sys.hook("onWrite", this.path);
      if (entry.comp) io.err(`${entry.comp === "compress" ? "gzip" : entry.comp}: stdout: No space left on device\ntar: ${this.archive}: Cannot write: Broken pipe\ntar: Child returned status 1\n${FATAL}\n`);
      else io.err(`tar: ${this.archive}: Wrote only ${kept % 10240} of 10240 bytes\n${FATAL}\n`);
      return 2;
    }
    fs.map[this.path] = clean({ ...meta, ...entry });
    fs.changed();
    sys.effect(`archive:${this.path}:${covered.join(",")}`);
    sys.hook("onWrite", this.path);
    return 0;
  }

  async create() {
    const { io, fs, o } = this;
    if (!o.ops.length) throw new CmdError(`tar: Cowardly refusing to create an empty archive\n${TRY}`, 2);
    if (!this.toStdout) {
      const werr = fs.writeError(this.path, io.ctx);
      if (werr) {
        io.err(`tar: ${this.archive}: Cannot open: ${werr}\n${FATAL}\n`);
        return 2;
      }
    }
    const got = await this.gather();
    if (!got) return 2;
    const code = this.store(this.build(got.items.map(([m]) => m), this.compFlag()), got.covered);
    if (code) return code;
    if (o.removeFiles) this.removeSources(got.items);
    return this.finish({ complete: true }, []);
  }

  removeSources(items) {
    const { io, fs } = this;
    const order = [...items.filter(([m]) => m.t === "f"), ...items.filter(([m]) => m.t === "d").reverse()];
    for (const [m, abs] of order) {
      const err = fs.remove(abs, io.ctx, { dirOk: m.t === "d" });
      if (err) {
        io.err(`tar: ${m.n}: Cannot ${m.t === "d" ? "rmdir" : "unlink"}: ${err}\n`);
        this.errors = true;
      }
    }
  }

  async update() {
    const { io, fs } = this;
    let existing = { members: [], complete: true };
    if (!this.toStdout && fs.get(this.path)) {
      const e = fs.get(this.path);
      if (e.comp || this.compFlag()) throw new CmdError(`tar: Cannot update compressed archives\n${TRY}`, 2);
      existing = await this.readArchive();
      if (!existing) return 2;
    } else if (this.compFlag()) throw new CmdError(`tar: Cannot update compressed archives\n${TRY}`, 2);
    if (!this.toStdout) {
      const werr = fs.writeError(this.path, io.ctx);
      if (werr) {
        io.err(`tar: ${this.archive}: Cannot open: ${werr}\n${FATAL}\n`);
        return 2;
      }
    }
    const got = await this.gather();
    if (!got) return 2;
    let added = got.items.map(([m]) => m);
    if (this.mode === "u") {
      const newest = new Map(existing.members.map((m) => [m.n, m.m]));
      added = added.filter((m) => m.t === "d" ? !newest.has(m.n) : !(newest.get(m.n) >= m.m));
    }
    const code = this.store(this.build([...existing.members, ...added], null), got.covered);
    return code || this.finish({ complete: true }, []);
  }

  async list() {
    const a = await this.readArchive();
    if (!a) return 2;
    const { list, unmatched } = this.select(a.members);
    for (const [m] of list) this.io.out((this.o.v ? this.long(m) : display(m)) + "\n");
    return this.finish(a, unmatched);
  }

  ensureDir(path, ctxName) {
    const { fs, io, sys } = this;
    if (fs.isDir(path)) return true;
    if (fs.get(path)) {
      io.err(`tar: ${ctxName}: Cannot open: Not a directory\n`);
      this.errors = true;
      return false;
    }
    if (!this.ensureDir(dirOf(path), ctxName)) return false;
    const err = fs.canModify(path, io.ctx);
    if (err) {
      io.err(`tar: ${ctxName}: Cannot mkdir: ${err}\n`);
      this.errors = true;
      return false;
    }
    fs.map[path] = { d: 1, m: sys.now(), o: io.user };
    fs.changed();
    return true;
  }

  async extract() {
    const { io, fs, sys, o } = this;
    const a = await this.readArchive();
    if (!a) return 2;
    const { list, unmatched } = this.select(a.members);
    const base = io.abs(o.lastDir ?? ".");
    if (o.lastDir && !fs.isDir(base)) {
      io.err(`tar: ${o.lastDir}: Cannot open: No such file or directory\n${FATAL}\n`);
      return 2;
    }
    const strip = Number(o.strip ?? 0);
    const keepOwner = io.root && !o.noSameOwner;
    let wrote = 0;
    for (const [m] of list) {
      let rel = m.n.replace(/^\/+/, "");
      if (strip) {
        const parts = rel.split("/").filter((p) => p && p !== ".");
        if (parts.length <= strip) continue;
        rel = parts.slice(strip).join("/");
      }
      if (rel.split("/").includes("..")) {
        io.err(`tar: ${m.n}: Member name contains '..'\n`);
        this.errors = true;
        continue;
      }
      this.verbose(m);
      if (o.O) {
        if (m.t === "f") io.out(m.tarList ? encodeBlob(m) : m.c ?? "");
        continue;
      }
      const target = o.P && m.n.startsWith("/") ? normPath(m.n) : normPath(`${base}/${rel}`);
      if (m.t === "d") {
        this.ensureDir(target, m.n);
        continue;
      }
      if (!this.ensureDir(dirOf(target), m.n)) continue;
      const prev = fs.map[target];
      if (fs.isDir(target)) {
        io.err(`tar: ${m.n}: Cannot open: Is a directory\n`);
        this.errors = true;
        continue;
      }
      if (prev && o.skipOld) continue;
      if (prev && (o.k || (o.keepNewer && (prev.m ?? 0) > (m.m ?? 0)))) {
        if (o.k) {
          io.err(`tar: ${m.n}: Cannot open: File exists\n`);
          this.errors = true;
        }
        continue;
      }
      const merr = fs.canModify(target, io.ctx);
      if (merr) {
        io.err(`tar: ${m.n}: Cannot open: ${merr}\n`);
        this.errors = true;
        continue;
      }
      const meta = { m: o.m ? sys.now() : m.m, o: keepOwner ? m.o : io.user, g: keepOwner ? m.g : undefined, p: io.root || o.p ? m.p : (m.p ?? 0o644) & ~0o022 };
      const body = {};
      for (const k of CONTENT_FIELDS) if (m[k] !== undefined) body[k] = m[k];
      if (m.tags) body.tags = m.tags;
      const need = Math.ceil((m.size ?? 0) / 4096) * 4096 - alloc(prev);
      if (fs.spaceError(target, need)) {
        const room = Math.max(0, fs.free(fs.mountFor(target)) + alloc(prev));
        fs.map[target] = clean({ ...meta, s: Math.floor(room / 4096) * 4096, partial: true });
        io.err(`tar: ${m.n}: Cannot write: No space left on device\n`);
        this.errors = true;
      } else fs.map[target] = clean({ ...meta, ...body });
      fs.changed();
      sys.effect(`write:${target}`);
      sys.hook("onWrite", target);
      wrote++;
    }
    if (wrote) sys.effect(`extract:${this.path ?? "-"}->${base}`);
    return this.finish(a, unmatched);
  }

  async diff() {
    const { io, fs, o } = this;
    const a = await this.readArchive();
    if (!a) return 2;
    const { list, unmatched } = this.select(a.members);
    const base = io.abs(o.lastDir ?? ".");
    let differ = false;
    const note = (m, what) => {
      io.out(`${m.n.replace(/\/$/, "")}: ${what}\n`);
      differ = true;
    };
    for (const [m] of list) {
      if (o.v) io.out(display(m) + "\n");
      const st = fs.stat(normPath(`${base}/${m.n.replace(/^\/+/, "")}`));
      if (!st) {
        io.err(`tar: ${m.n.replace(/\/$/, "")}: Warning: Cannot stat: No such file or directory\n`);
        differ = true;
        continue;
      }
      if ((m.t === "d") !== (st.type === "dir")) {
        note(m, "File type differs");
        continue;
      }
      if (m.t === "d") continue;
      if ((st.mode & 0o7777) !== ((m.p ?? 0o644) & 0o7777)) note(m, "Mode differs");
      if (st.owner !== (m.o ?? st.owner)) note(m, "Uid differs");
      if (st.mtime !== m.m) note(m, "Mod time differs");
      if (st.size !== (m.size ?? 0)) note(m, "Size differs");
      else if (JSON.stringify([st.entry.c, st.entry.s]) !== JSON.stringify([m.c, m.s])) note(m, "Contents differ");
    }
    return this.finish(a, unmatched, differ ? 1 : 0);
  }

  async concatOrDelete() {
    const { io, fs } = this;
    if (this.toStdout) throw new CmdError(`tar: Options '-Aru' are incompatible with '-f -'\n${TRY}`, 2);
    const a = await this.readArchive();
    if (!a) return 2;
    if (a.comp) throw new CmdError(`tar: Cannot update compressed archives\n${TRY}`, 2);
    let members = a.members;
    let unmatched = [];
    if (this.mode === "delete") {
      const sel = this.select(members);
      const gone = new Set(sel.list.map(([m]) => m));
      members = members.filter((m) => !gone.has(m));
      unmatched = sel.unmatched;
    } else {
      for (const op of this.o.ops) {
        if (op.name === undefined) continue;
        const r = fs.read(io.abs(op.name), io.ctx);
        if (r.error || !r.entry?.tarList) {
          io.err(r.error ? `tar: ${op.name}: Cannot open: ${r.error}\n` : `tar: ${op.name}: This does not look like a tar archive\n`);
          this.errors = true;
          continue;
        }
        members = [...members, ...r.entry.tarList];
      }
    }
    const code = this.store(this.build(members, null), []);
    return code || this.finish(a, unmatched);
  }
}

export async function tar(args, io) {
  const o = parseTar(args);
  if (o.help) {
    io.out(HELP);
    return 0;
  }
  if (o.usage) {
    io.out("Usage: tar [-AcdrtuxGnSkUWOmpsMBiajJzZhPlRvwo?] [-g FILE] [-C DIR] [-T FILE] [-V WORD] [-X FILE]\n            [-f ARCHIVE] [FILE...]\n");
    return 0;
  }
  if (o.version) {
    io.out(VERSION);
    return 0;
  }
  if (!o.modes.length) throw new CmdError(`tar: You must specify one of the '-Acdtrux', '--delete' or '--test-label' options\n${TRY}`, 2);
  if (o.modes.length > 1) throw new CmdError(`tar: You may not specify more than one '-Acdtrux', '--delete' or  '--test-label' option\n${TRY}`, 2);
  const mode = o.modes[0];
  const t = new Tar(io, o, mode);
  if (mode === "c") return t.create();
  if (mode === "t") return t.list();
  if (mode === "x") return t.extract();
  if (mode === "r" || mode === "u") return t.update();
  if (mode === "d") return t.diff();
  return t.concatOrDelete();
}

export const TAR_COMMANDS = { tar };
