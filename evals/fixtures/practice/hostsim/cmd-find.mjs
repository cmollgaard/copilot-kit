// find (GNU findutils 4.9 behavior for the common tests and actions).
import { CmdError, confirm, groupId, inodeOf, lsTime, userInfo, writeFile } from "./cmdutil.mjs";
import { globToRegex } from "./shell.mjs";
import { parseDate, strftime } from "./text.mjs";
import { dirOf } from "./vfs.mjs";
import { applyMode } from "./cmd-perm.mjs";
import { allocBytes, ids, linkCount, lookup, modeStr, q } from "./fsutil.mjs";

const DAY = 86400000;
const ACTIONS = new Set(["-print", "-print0", "-printf", "-fprint", "-fprint0", "-fprintf", "-ls", "-fls", "-exec", "-execdir", "-ok", "-okdir", "-delete", "-quit"]);
const PATTERN_TESTS = new Set(["-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-lname", "-ilname"]);
const REGEX_TYPES = ["findutils-default", "ed", "emacs", "gnu-awk", "grep", "posix-awk", "awk", "posix-basic", "posix-egrep", "egrep", "posix-extended", "posix-minimal-basic", "sed"];
const BASIC_TYPES = new Set(["findutils-default", "ed", "emacs", "grep", "posix-basic", "posix-minimal-basic", "sed"]);
const SIZE_UNITS = { c: 1, w: 2, b: 512, k: 1024, M: 1048576, G: 1073741824 };
const KNOWN_DIRECTIVES = new Set("pfhPHskbmMugUGdyYinltacDFSZ%".split(""));

function baseName(disp) {
  if (/^\/+$/.test(disp)) return "/";
  const s = disp.replace(/\/+$/, "");
  return s.slice(s.lastIndexOf("/") + 1);
}

function numSpec(a, name) {
  const m = /^([+-]?)(\d+)$/.exec(a ?? "");
  if (!m) throw new CmdError(`find: invalid argument \`${a}' to \`${name}'`);
  return { cmp: m[1], n: Number(m[2]) };
}

function cmpNum(v, s) {
  return s.cmp === "+" ? v > s.n : s.cmp === "-" ? v < s.n : v === s.n;
}

function findRegex(src, type, icase) {
  let s = src;
  if (BASIC_TYPES.has(type)) {
    let out = "";
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === "\\" && i + 1 < s.length) {
        const n = s[++i];
        out += "(){}|".includes(n) ? n : c + n;
      } else out += "(){}|".includes(c) ? "\\" + c : c;
    }
    s = out;
  }
  const classes = { alpha: "a-zA-Z", digit: "0-9", alnum: "a-zA-Z0-9", upper: "A-Z", lower: "a-z", space: "\\s", xdigit: "0-9A-Fa-f", punct: "!-\\/:-@\\[-`{-~" };
  s = s.replace(/\[:(\w+):\]/g, (m, k) => classes[k] ?? m);
  try {
    return new RegExp(`^(?:${s})$`, icase ? "si" : "s");
  } catch {
    throw new CmdError(`find: invalid regular expression ${q(src)}`);
  }
}

function frac10(t) {
  return String(((t % 1000) + 1000) % 1000).padStart(3, "0") + "0000000";
}

function ctimeStr(t) {
  return `${strftime("%a %b %e %H:%M:%S", t)}.${frac10(t)} ${strftime("%Y", t)}`;
}

function timeFmt(t, k) {
  if (k === "@") return `${Math.floor(t / 1000)}.${frac10(t)}`;
  if (k === "+") return `${strftime("%Y-%m-%d", t)}+${strftime("%H:%M:%S", t)}.${frac10(t)}`;
  if (k === "S") return `${strftime("%S", t)}.${frac10(t)}`;
  if (k === "T") return `${strftime("%H:%M:%S", t)}.${frac10(t)}`;
  return strftime("%" + k, t);
}

const timeOf = (f, letter) => (letter === "A" || letter === "a" ? f.st.entry.a ?? f.st.mtime : letter === "C" || letter === "c" ? f.st.entry.ct ?? f.st.mtime : f.st.mtime);

class Find {
  constructor(io, tokens) {
    this.io = io;
    this.fs = io.sys.fs;
    this.t = tokens;
    this.i = 0;
    this.now = io.sys.now();
    this.g = { maxdepth: Infinity, mindepth: 0, depth: false, explicitDepth: false, xdev: false, daystart: false, regextype: "emacs", status: 0, quit: false, batches: [], files: new Map(), hasAction: false, hasDelete: false, hasPrune: false };
    this.lastNonOption = null;
  }

  peek() {
    return this.t[this.i];
  }

  arg(name) {
    if (this.i >= this.t.length) throw new CmdError(`find: missing argument to \`${name}'`);
    return this.t[this.i++];
  }

  parse() {
    if (this.i >= this.t.length) return null;
    const e = this.parseComma();
    if (this.i < this.t.length) throw new CmdError("find: invalid expression; you have too many ')'");
    return e;
  }

  parseComma() {
    let l = this.parseOr();
    while (this.peek() === ",") {
      this.i++;
      l = { k: "comma", l, r: this.parseOr() };
    }
    return l;
  }

  parseOr() {
    let l = this.parseAnd();
    while (this.peek() === "-o" || this.peek() === "-or") {
      const op = this.t[this.i++];
      if (this.i >= this.t.length || [")", ","].includes(this.peek())) throw new CmdError(`find: invalid expression; you have used a binary operator '${op}' with nothing after it.`);
      l = { k: "or", l, r: this.parseAnd() };
    }
    return l;
  }

  parseAnd() {
    let l = this.parseUnary();
    while (this.i < this.t.length && ![")", "-o", "-or", ","].includes(this.peek())) {
      if (this.peek() === "-a" || this.peek() === "-and") {
        const op = this.t[this.i++];
        if (this.i >= this.t.length) throw new CmdError(`find: invalid expression; you have used a binary operator '${op}' with nothing after it.`);
      }
      l = { k: "and", l, r: this.parseUnary() };
    }
    return l;
  }

  parseUnary() {
    const tok = this.t[this.i];
    if (tok === "!" || tok === "-not") {
      this.i++;
      if (this.i >= this.t.length) throw new CmdError(`find: invalid expression; you have used a unary operator '${tok}' with nothing after it.`);
      return { k: "not", x: this.parseUnary() };
    }
    if (tok === "(") {
      this.i++;
      if (this.peek() === ")") throw new CmdError("find: invalid expression; empty parentheses are not allowed.");
      const e = this.parseComma();
      if (this.peek() !== ")") throw new CmdError("find: invalid expression; I was expecting to find a ')' somewhere but did not see one.");
      this.i++;
      return e;
    }
    if (tok === ")") throw new CmdError("find: invalid expression; you have too many ')'");
    if (["-o", "-or", "-a", "-and", ","].includes(tok)) throw new CmdError(`find: invalid expression; you have used a binary operator '${tok}' with nothing before it.`);
    this.i++;
    if (!tok.startsWith("-") || tok === "-") {
      const prev = this.t[this.i - 3];
      const hint = PATTERN_TESTS.has(prev) ? `\nfind: possible unquoted pattern after predicate \`${prev}'?` : "";
      throw new CmdError(`find: paths must precede expression: \`${tok}'${hint}`);
    }
    const fn = this.primary(tok);
    return { k: "test", fn };
  }

  globalOpt(tok) {
    if (this.lastNonOption) this.io.err(`find: warning: you have specified the global option ${tok} after the argument ${this.lastNonOption}, but global options are not positional, i.e., ${tok} affects tests specified before it as well as those specified after it.  Please specify global options before other arguments.\n`);
  }

  primary(tok) {
    const io = this.io;
    const fs = this.fs;
    const g = this.g;
    const T = () => true;
    if (tok === "-maxdepth" || tok === "-mindepth") {
      const a = this.arg(tok);
      if (!/^\d+$/.test(a)) throw new CmdError(`find: Expected a positive decimal integer argument to ${tok}, but got \`${a}'`);
      this.globalOpt(tok);
      g[tok.slice(1)] = Number(a);
      return T;
    }
    if (tok === "-depth" || tok === "-d") {
      this.globalOpt(tok);
      g.depth = g.explicitDepth = true;
      return T;
    }
    if (tok === "-xdev" || tok === "-mount") {
      this.globalOpt(tok);
      g.xdev = true;
      return T;
    }
    if (["-noleaf", "-ignore_readdir_race", "-noignore_readdir_race", "-follow", "-warn", "-nowarn"].includes(tok)) return T;
    if (tok === "-daystart") {
      g.daystart = true;
      return T;
    }
    if (tok === "-regextype") {
      const a = this.arg(tok);
      if (!REGEX_TYPES.includes(a)) throw new CmdError(`find: Unknown regular expression type ${q(a)}; valid types are ${REGEX_TYPES.map(q).join(", ")}.`);
      g.regextype = a;
      return T;
    }
    this.lastNonOption = tok;
    if (ACTIONS.has(tok)) g.hasAction = true;
    const nowRef = () => (g.daystart ? Math.floor(this.now / DAY) * DAY + DAY : this.now);
    switch (tok) {
      case "-true":
        return T;
      case "-false":
        return () => false;
      case "-name":
      case "-iname": {
        const pat = this.arg(tok);
        if (pat.includes("/") && pat !== "/") io.err(`find: warning: '${tok}' matches against basenames only, but the given pattern contains a directory separator ('/'), thus the expression will evaluate to false all the time.  Did you mean '-wholename'?\n`);
        const re = globToRegex(pat, { slash: true });
        const rx = tok === "-iname" ? new RegExp(re.source, "si") : re;
        return (f) => rx.test(baseName(f.disp));
      }
      case "-path":
      case "-wholename":
      case "-ipath":
      case "-iwholename": {
        const re = globToRegex(this.arg(tok), { slash: true });
        const rx = tok.startsWith("-i") ? new RegExp(re.source, "si") : re;
        return (f) => rx.test(f.disp);
      }
      case "-regex":
      case "-iregex": {
        const rx = findRegex(this.arg(tok), g.regextype, tok === "-iregex");
        return (f) => rx.test(f.disp);
      }
      case "-lname":
      case "-ilname":
        this.arg(tok);
        return () => false;
      case "-type":
      case "-xtype": {
        const a = this.arg(tok);
        const letters = a.split(",");
        if (letters.some((l) => l.length > 1) && !a.includes(",")) throw new CmdError(`find: Must separate multiple arguments to ${tok} using: ','`);
        for (const l of letters) if (!/^[bcdpflsD]$/.test(l)) throw new CmdError(`find: Unknown argument to ${tok}: ${l}`);
        return (f) => letters.includes(f.st.type === "dir" ? "d" : "f");
      }
      case "-mtime":
      case "-atime":
      case "-ctime":
      case "-mmin":
      case "-amin":
      case "-cmin": {
        const spec = numSpec(this.arg(tok), tok);
        const days = tok.endsWith("time");
        const letter = tok[1];
        return (f) => {
          const age = (nowRef() - timeOf(f, letter)) / (days ? DAY : 60000);
          if (days) return cmpNum(Math.floor(age), spec);
          return spec.cmp === "+" ? age > spec.n : spec.cmp === "-" ? age < spec.n : Math.ceil(age) === spec.n;
        };
      }
      case "-newer":
      case "-anewer":
      case "-cnewer": {
        const a = this.arg(tok);
        const r = lookup(io, a);
        if (r.error) throw new CmdError(`find: ${q(a)}: ${r.error}`);
        const ref = r.st.mtime;
        const letter = tok === "-newer" ? "m" : tok[1];
        return (f) => timeOf(f, letter) > ref;
      }
      case "-size": {
        const a = this.arg(tok);
        const m = /^([+-]?)(\d+)(.*)$/.exec(a);
        if (!m) throw new CmdError(`find: invalid argument \`${a}' to \`-size'`);
        if (m[3] && !(m[3] in SIZE_UNITS)) throw new CmdError(`find: invalid -size type \`${m[3]}'`);
        const unit = SIZE_UNITS[m[3] || "b"];
        const spec = { cmp: m[1], n: Number(m[2]) };
        return (f) => cmpNum(Math.ceil(f.st.size / unit), spec);
      }
      case "-empty":
        return (f) => (f.st.type === "dir" ? fs.children(f.path).length === 0 : f.st.size === 0);
      case "-user": {
        const a = this.arg(tok);
        if (/^\d+$/.test(a)) return (f) => ids(io, f.st).uid === Number(a);
        if (!userInfo(io.sys, a)) throw new CmdError(`find: ${q(a)} is not the name of a known user`);
        return (f) => f.st.owner === a;
      }
      case "-group": {
        const a = this.arg(tok);
        if (/^\d+$/.test(a)) return (f) => ids(io, f.st).gid === Number(a);
        if (groupId(io.sys, a) === undefined) throw new CmdError(`find: ${q(a)} is not the name of an existing group`);
        return (f) => f.st.group === a;
      }
      case "-uid":
      case "-gid": {
        const spec = numSpec(this.arg(tok), tok);
        return (f) => cmpNum(ids(io, f.st)[tok.slice(1)], spec);
      }
      case "-nouser":
        return (f) => !userInfo(io.sys, f.st.owner);
      case "-nogroup":
        return (f) => groupId(io.sys, f.st.group) === undefined && !userInfo(io.sys, f.st.group);
      case "-perm": {
        const a = this.arg(tok);
        const kind = a[0] === "-" || a[0] === "/" ? a[0] : "=";
        const spec = kind === "=" ? a : a.slice(1);
        const mode = /^[0-7]+$/.test(spec) ? parseInt(spec, 8) : spec && !spec.startsWith("+") ? applyMode(spec, 0, false) : null;
        if (mode === null || mode === undefined) throw new CmdError(`find: invalid mode ${q(a)}`);
        return (f) => {
          const p = f.st.mode & 0o7777;
          return kind === "=" ? p === mode : kind === "-" ? (p & mode) === mode : mode === 0 || (p & mode) !== 0;
        };
      }
      case "-readable":
        return (f) => this.access(f, 4);
      case "-writable":
        return (f) => this.access(f, 2);
      case "-executable":
        return (f) => this.access(f, 1);
      case "-links": {
        const spec = numSpec(this.arg(tok), tok);
        return (f) => cmpNum(linkCount(fs, f.path, f.st), spec);
      }
      case "-inum": {
        const spec = numSpec(this.arg(tok), tok);
        return (f) => cmpNum(inodeOf(f.path), spec);
      }
      case "-samefile": {
        const a = this.arg(tok);
        const r = lookup(io, a);
        if (r.error) throw new CmdError(`find: ${q(a)}: ${r.error}`);
        return (f) => f.path === r.path;
      }
      case "-fstype": {
        const a = this.arg(tok);
        return (f) => (fs.mountFor(f.path)?.type ?? "ext4") === a;
      }
      case "-print":
        return (f) => (io.out(f.disp + "\n"), true);
      case "-print0":
        return (f) => (io.out(f.disp + "\0"), true);
      case "-printf": {
        const fmt = this.checkFormat(this.arg(tok));
        return (f) => (io.out(this.printf(fmt, f)), true);
      }
      case "-ls":
        return (f) => (io.out(this.lsLine(f)), true);
      case "-fprint":
      case "-fprint0":
      case "-fls":
      case "-fprintf": {
        const file = this.fileSink(this.arg(tok));
        const fmt = tok === "-fprintf" ? this.checkFormat(this.arg(tok)) : null;
        const render = (f) => (tok === "-fprint" ? f.disp + "\n" : tok === "-fprint0" ? f.disp + "\0" : tok === "-fls" ? this.lsLine(f) : this.printf(fmt, f));
        return (f) => (g.files.set(file, g.files.get(file) + render(f)), true);
      }
      case "-delete":
        g.depth = true;
        g.hasDelete = true;
        return (f) => this.del(f);
      case "-prune":
        g.hasPrune = true;
        return (f) => {
          if (!g.depth) f.prune = true;
          return true;
        };
      case "-quit":
        return () => {
          g.quit = true;
          return true;
        };
      case "-exec":
      case "-execdir":
      case "-ok":
      case "-okdir":
        return this.execAction(tok);
      default:
        if (/^-newer[aBcm]t$/.test(tok)) {
          const a = this.arg(tok);
          const ref = parseDate(a, this.now);
          if (ref === null || !Number.isFinite(ref)) throw new CmdError(`find: I cannot figure out how to interpret \`${a}' as a date or time`);
          return (f) => timeOf(f, tok[6]) > ref;
        }
        if (/^-newer[aBcm][aBcm]$/.test(tok)) {
          const a = this.arg(tok);
          const r = lookup(io, a);
          if (r.error) throw new CmdError(`find: ${q(a)}: ${r.error}`);
          const ref = timeOf({ st: r.st }, tok[7]);
          return (f) => timeOf(f, tok[6]) > ref;
        }
        throw new CmdError(`find: unknown predicate \`${tok}'`);
    }
  }

  fileSink(name) {
    const path = this.io.abs(name);
    if (!this.g.files.has(path)) this.g.files.set(path, "");
    return path;
  }

  checkFormat(fmt) {
    const re = /%[-+ #0]*\d*(?:\.\d+)?([TACB].|.?)/gs;
    let m;
    while ((m = re.exec(fmt))) {
      const d = m[1];
      if (!d) this.io.err("find: warning: format directive `%' at end of string\n");
      else if (!"TACB".includes(d[0]) && !KNOWN_DIRECTIVES.has(d)) this.io.err(`find: warning: unrecognized format directive \`%${d}'\n`);
    }
    return fmt;
  }

  access(f, bit) {
    const io = this.io;
    if (bit === 2) return !this.fs.canModify(f.path, io.ctx);
    if (io.root) return bit === 4 || f.st.type === "dir" || (f.st.mode & 0o111) !== 0;
    if (this.fs.readError(f.path, io.ctx)) return false;
    const groups = userInfo(io.sys, io.user)?.groups ?? [];
    const shift = f.st.owner === io.user ? 6 : groups.includes(f.st.group) ? 3 : 0;
    return ((f.st.mode >> shift) & bit) !== 0;
  }

  directive(d, f) {
    const st = f.st;
    switch (d) {
      case "p": return f.disp;
      case "f": return baseName(f.disp);
      case "h": {
        const s = f.disp.replace(/\/+$/, "");
        const k = s.lastIndexOf("/");
        return k < 0 ? "." : k === 0 ? "/" : s.slice(0, k);
      }
      case "P": return f.disp === f.start ? "" : f.disp.slice(f.start.length + (f.start.endsWith("/") ? 0 : 1));
      case "H": return f.start;
      case "s": return st.size;
      case "k": return Math.ceil(allocBytes(st) / 1024);
      case "b": return Math.ceil(allocBytes(st) / 512);
      case "m": return (st.mode & 0o7777).toString(8);
      case "M": return modeStr(st);
      case "u": return st.owner;
      case "g": return st.group;
      case "U": return ids(this.io, st).uid;
      case "G": return ids(this.io, st).gid;
      case "d": return f.depth;
      case "y":
      case "Y": return st.type === "dir" ? "d" : "f";
      case "i": return inodeOf(f.path);
      case "n": return linkCount(this.fs, f.path, st);
      case "l": return "";
      case "t":
      case "a":
      case "c": return ctimeStr(timeOf(f, d));
      case "D": return 64769;
      case "F": return this.fs.mountFor(f.path)?.type ?? "ext4";
      case "S": return st.entry?.sparse ? "0" : "1";
      case "Z": return "?";
      case "%": return "%";
      default: return null;
    }
  }

  printf(fmt, f) {
    let out = "";
    for (let i = 0; i < fmt.length; i++) {
      const c = fmt[i];
      if (c === "\\" && i + 1 < fmt.length) {
        const n = fmt[++i];
        if (/[0-7]/.test(n)) {
          let o = n;
          while (o.length < 3 && /[0-7]/.test(fmt[i + 1] ?? "")) o += fmt[++i];
          out += String.fromCharCode(parseInt(o, 8));
        } else if (n === "c") return out;
        else out += { n: "\n", t: "\t", "\\": "\\", a: "\x07", b: "\b", f: "\f", r: "\r", v: "\v" }[n] ?? "\\" + n;
        continue;
      }
      if (c !== "%") {
        out += c;
        continue;
      }
      const m = /^([-+ #0]*)(\d*)(?:\.(\d+))?/.exec(fmt.slice(i + 1));
      i += m[0].length + 1;
      const d = fmt[i];
      let v;
      if (d !== undefined && "TACB".includes(d)) v = timeFmt(timeOf(f, d), fmt[++i] ?? "");
      else v = d === undefined ? null : this.directive(d, f);
      if (v === null) {
        out += "%" + m[0] + (d ?? "");
        continue;
      }
      v = String(v);
      if (m[3] !== undefined) v = v.slice(0, Number(m[3]));
      if (m[2]) v = m[1].includes("-") ? v.padEnd(Number(m[2])) : v.padStart(Number(m[2]), m[1].includes("0") && /^\d+$/.test(v) ? "0" : " ");
      out += v;
    }
    return out;
  }

  lsLine(f) {
    const st = f.st;
    const n = linkCount(this.fs, f.path, st);
    return `${String(inodeOf(f.path)).padStart(9)} ${String(allocBytes(st) / 1024).padStart(6)} ${modeStr(st)} ${String(n).padStart(3)} ${st.owner.padEnd(8)} ${st.group.padEnd(8)} ${String(st.size).padStart(8)} ${lsTime(st.mtime, this.now)} ${f.disp}\n`;
  }

  del(f) {
    if (f.disp === "." || f.disp === "./") return true;
    const why = this.fs.remove(f.path, this.io.ctx, { dirOk: f.st.type === "dir" });
    if (why) {
      this.io.err(`find: cannot delete ${q(f.disp)}: ${why}\n`);
      this.g.status = 1;
      return false;
    }
    return true;
  }

  execAction(tok) {
    const cmd = [];
    let plus = false;
    for (;;) {
      if (this.i >= this.t.length) throw new CmdError(`find: missing argument to \`${tok}'`);
      const a = this.t[this.i++];
      if (a === ";") break;
      if (a === "+" && cmd.at(-1) === "{}" && !tok.startsWith("-ok")) {
        cmd.pop();
        plus = true;
        break;
      }
      cmd.push(a);
    }
    if (!cmd.length) throw new CmdError(`find: missing argument to \`${tok}'`);
    const inDir = tok.endsWith("dir");
    const nameOf = (f) => (inDir ? "./" + baseName(f.disp) : f.disp);
    if (plus) {
      const batch = { cmd, inDir, items: [] };
      this.g.batches.push(batch);
      return (f) => (batch.items.push(f), true);
    }
    return async (f) => {
      const name = nameOf(f);
      const argv = cmd.map((a) => a.replaceAll("{}", name));
      if (tok.startsWith("-ok") && !(await confirm(this.io, `< ${argv[0]} ... ${name} > ? `))) return false;
      return (await this.run(argv, inDir ? dirOf(f.path) : null)) === 0;
    };
  }

  run(argv, cwd) {
    const io = this.io;
    if (!cwd) return io.run(argv);
    return io.shell.dispatch(argv, { ...io.ctx, st: { ...io.ctx.st, cwd } });
  }

  async evaluate(n, f) {
    switch (n.k) {
      case "and":
        return (await this.evaluate(n.l, f)) && (await this.evaluate(n.r, f));
      case "or":
        return (await this.evaluate(n.l, f)) || (await this.evaluate(n.r, f));
      case "comma":
        await this.evaluate(n.l, f);
        return this.evaluate(n.r, f);
      case "not":
        return !(await this.evaluate(n.x, f));
      default:
        return n.fn(f);
    }
  }

  async visit(path, disp, depth, start, mount) {
    const g = this.g;
    const st = this.fs.stat(path);
    if (!st || g.quit) return;
    const f = { path, disp, depth, st, start, prune: false };
    const here = async () => {
      if (depth >= g.mindepth) await this.evaluate(this.expr, f);
    };
    if (!g.depth) await here();
    if (g.quit) return;
    if (st.type === "dir" && depth < g.maxdepth && !f.prune) {
      const denied = this.fs.readError(path, this.io.ctx);
      if (denied) {
        this.io.err(`find: ${q(disp)}: ${denied}\n`);
        g.status = 1;
      } else if (!(g.xdev && (this.fs.mountFor(path)?.mount ?? "/") !== mount)) {
        for (const name of [...this.fs.children(path)]) {
          await this.visit(path === "/" ? `/${name}` : `${path}/${name}`, disp.endsWith("/") ? disp + name : `${disp}/${name}`, depth + 1, start, mount);
          if (g.quit) return;
        }
      }
    }
    if (g.depth) await here();
  }

  async flush() {
    for (const b of this.g.batches) {
      const groups = new Map();
      for (const f of b.items) {
        const key = b.inDir ? dirOf(f.path) : "";
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(b.inDir ? "./" + baseName(f.disp) : f.disp);
      }
      for (const [cwd, names] of groups) {
        for (let k = 0; k < names.length; k += 4096) {
          if ((await this.run([...b.cmd, ...names.slice(k, k + 4096)], cwd || null)) !== 0) this.g.status = 1;
        }
      }
    }
    for (const [path, text] of this.g.files) {
      const why = writeFile(this.io, path, text);
      if (why) {
        this.io.err(`find: ${q(path)}: ${why}\n`);
        this.g.status = 1;
      }
    }
  }
}

export async function find(args, io) {
  if (args[0] === "--help") {
    io.out("Usage: find [-H] [-L] [-P] [-Olevel] [-D debugopts] [path...] [expression]\n\ndefault path is the current directory; default expression is -print\n");
    return 0;
  }
  if (args[0] === "--version") {
    io.out("find (GNU findutils) 4.9.0\nCopyright (C) 2022 Free Software Foundation, Inc.\n");
    return 0;
  }
  let k = 0;
  while (k < args.length && /^-([HLP]|O\d?|D)$/.test(args[k])) k += args[k] === "-D" ? 2 : 1;
  if (args[k] === "--") k++;
  const starts = [];
  while (k < args.length && !((args[k].startsWith("-") && args[k] !== "-") || ["(", ")", "!", ","].includes(args[k]))) starts.push(args[k++]);
  const run = new Find(io, args.slice(k));
  let expr = run.parse();
  const g = run.g;
  if (g.hasDelete && g.hasPrune && !g.explicitDepth) throw new CmdError("find: The -delete action automatically turns on -depth, but -prune does nothing when -depth is in effect.  If you want to carry on anyway, just explicitly use the -depth option.");
  const print = { k: "test", fn: (f) => (io.out(f.disp + "\n"), true) };
  if (!expr) expr = print;
  else if (!g.hasAction) expr = { k: "and", l: expr, r: print };
  run.expr = expr;
  for (const s of starts.length ? starts : ["."]) {
    if (g.quit) break;
    const r = lookup(io, s);
    if (r.error) {
      io.err(`find: ${q(s)}: ${r.error}\n`);
      g.status = 1;
      continue;
    }
    await run.visit(r.path, s, 0, s, run.fs.mountFor(r.path)?.mount ?? "/");
  }
  await run.flush();
  return g.status;
}

export const FIND_COMMANDS = { find };
