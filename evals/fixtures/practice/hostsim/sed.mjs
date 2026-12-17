// GNU sed subset for the host simulator: addresses and ranges, blocks,
// labels, hold space, s///, y, a/i/c, r/w, n/N/D/P, q/Q and in-place edits.
import { posixToJs, makeRegex } from "./text.mjs";
import { CmdError, getopt, readInput } from "./cmdutil.mjs";
import { baseOf, dirOf, normPath } from "./vfs.mjs";

function parseScript(script, extended) {
  const ins = [];
  const labels = new Map();
  const stack = [];
  const wfiles = new Set();
  const n = script.length;
  let i = 0;
  const fail = (msg) => {
    throw new CmdError(`sed: -e expression #1, char ${Math.max(1, Math.min(i, n))}: ${msg}`, 1);
  };
  const skipBlank = () => {
    while (i < n && (script[i] === " " || script[i] === "\t" || script[i] === "\r")) i++;
  };
  const readNum = () => {
    const m = /^\d+/.exec(script.slice(i));
    if (!m) return null;
    i += m[0].length;
    return Number(m[0]);
  };
  const readDelimited = (delim, regex, msg) => {
    let out = "";
    while (i < n) {
      const ch = script[i++];
      if (ch === delim) return out;
      if (ch === "\\") {
        const nx = script[i++];
        if (nx === undefined) break;
        if (nx === delim) out += !regex && delim === "&" ? "\\&" : delim;
        else if (nx === "\n") out += regex ? "\\n" : "\n";
        else out += "\\" + nx;
        continue;
      }
      if (ch === "\n" && regex) break;
      out += ch;
    }
    return fail(msg);
  };
  const compileRe = (src, flags) => {
    if (src === "") return { empty: true, flags };
    const js = posixToJs(src, { extended });
    const re = makeRegex(js, "s" + flags);
    if (!re) {
      if (/\[/.test(src) && !/\]/.test(src)) fail("Unmatched [, [^, [:, [., or [=");
      const open = extended ? /(^|[^\\])\(/ : /\\\(/;
      const close = extended ? /(^|[^\\])\)/ : /\\\)/;
      if (open.test(src) && !close.test(src)) fail("Unmatched ( or \\(");
      if (/\\\{|\{/.test(src)) fail("Invalid content of \\{\\}");
      fail("Invalid preceding regular expression");
    }
    return { re, groups: new RegExp(js + "|").exec("").length - 1 };
  };
  const parseAddr = () => {
    const ch = script[i];
    if (ch !== undefined && ch >= "0" && ch <= "9") {
      const num = readNum();
      if (script[i] === "~") {
        i++;
        return { t: "step", first: num, step: readNum() ?? 0 };
      }
      return num === 0 ? { t: "zero" } : { t: "n", n: num };
    }
    if (ch === "$") {
      i++;
      return { t: "$" };
    }
    if (ch === "/" || ch === "\\") {
      let delim = "/";
      if (ch === "\\") {
        i++;
        delim = script[i];
      }
      i++;
      const src = readDelimited(delim, true, "unterminated address regex");
      let flags = "";
      while (script[i] === "I" || script[i] === "M") flags += script[i++] === "I" ? "i" : "m";
      return { t: "re", ...compileRe(src, flags) };
    }
    return null;
  };
  const endCmd = () => {
    skipBlank();
    if (i >= n) return;
    const ch = script[i];
    if (ch === ";" || ch === "\n") {
      i++;
      return;
    }
    if (ch === "}" || ch === "#") return;
    i++;
    fail(`extra characters after command`);
  };
  const readLabel = () => {
    skipBlank();
    let s = "";
    while (i < n && !/[\s;]/.test(script[i])) s += script[i++];
    endCmd();
    return s;
  };
  const readFilename = () => {
    skipBlank();
    let s = "";
    while (i < n && script[i] !== "\n") s += script[i++];
    if (i < n) i++;
    return s;
  };
  const readText = () => {
    skipBlank();
    if (script[i] === "\\") {
      i++;
      if (script[i] === "\n") i++;
    }
    let s = "";
    while (i < n) {
      const ch = script[i++];
      if (ch === "\\") {
        const nx = script[i++];
        if (nx === undefined) break;
        s += nx === "t" ? "\t" : nx;
        continue;
      }
      if (ch === "\n") break;
      s += ch;
    }
    return s;
  };
  if (script.startsWith("#n\n") || script === "#n") ins.quietFromScript = true;

  for (;;) {
    while (i < n && /[\s;]/.test(script[i])) i++;
    if (i >= n) break;
    if (script[i] === "#") {
      while (i < n && script[i] !== "\n") i++;
      continue;
    }
    const instr = { a1: parseAddr(), a2: null, neg: false };
    if (instr.a1) {
      skipBlank();
      if (script[i] === ",") {
        i++;
        skipBlank();
        const ch = script[i];
        if (ch === "+" || ch === "~") {
          i++;
          instr.a2 = { t: ch === "+" ? "plus" : "mult", n: readNum() ?? 0 };
        } else {
          instr.a2 = parseAddr();
          if (!instr.a2) fail("unexpected `,'");
          if (instr.a2.t === "zero") fail("invalid usage of line address 0");
          if (instr.a2.t === "step") instr.a2 = { t: "n", n: instr.a2.first };
        }
      }
      if (instr.a1.t === "zero" && (!instr.a2 || instr.a2.t !== "re")) fail("invalid usage of line address 0");
    }
    skipBlank();
    while (script[i] === "!") {
      instr.neg = true;
      i++;
      skipBlank();
    }
    if (i >= n) fail("missing command");
    const c = script[i++];
    instr.cmd = c;
    switch (c) {
      case "{":
        stack.push(ins.length);
        break;
      case "}":
        if (instr.a1) fail("unexpected `}'");
        if (!stack.length) fail("unexpected `}'");
        ins[stack.pop()].end = ins.length;
        endCmd();
        break;
      case "=":
      case "d":
      case "D":
      case "g":
      case "G":
      case "h":
      case "H":
      case "n":
      case "N":
      case "p":
      case "P":
      case "x":
      case "z":
      case "F":
        endCmd();
        break;
      case "l":
      case "L":
      case "q":
      case "Q":
        skipBlank();
        instr.num = readNum();
        endCmd();
        break;
      case ":": {
        if (instr.a1) fail(": doesn't want any addresses");
        const name = readLabel();
        if (!name) fail('":" lacks a label');
        labels.set(name, ins.length);
        break;
      }
      case "b":
      case "t":
      case "T":
        instr.label = readLabel();
        break;
      case "a":
      case "i":
      case "c":
        instr.text = readText();
        break;
      case "r":
      case "R":
      case "w":
      case "W":
        instr.file = readFilename();
        if (!instr.file) fail(`missing filename in r/R/w/W commands`);
        if (c === "w" || c === "W") wfiles.add(instr.file);
        break;
      case "v":
        readLabel();
        break;
      case "y": {
        const delim = script[i++];
        if (!delim || delim === "\n" || delim === "\\") fail("unterminated `y' command");
        const unesc = (s) => s.replace(/\\(.)/gs, (_, x) => (x === "n" ? "\n" : x === "t" ? "\t" : x));
        const src = [...unesc(readDelimited(delim, false, "unterminated `y' command"))];
        const dst = [...unesc(readDelimited(delim, false, "unterminated `y' command"))];
        if (src.length !== dst.length) fail("strings for `y' command are different lengths");
        instr.map = new Map(src.map((ch, k) => [ch, dst[k]]));
        endCmd();
        break;
      }
      case "s": {
        const delim = script[i++];
        if (!delim || delim === "\n" || delim === "\\") fail("unterminated `s' command");
        const reSrc = readDelimited(delim, true, "unterminated `s' command");
        const repl = readDelimited(delim, false, "unterminated `s' command");
        const s = { g: false, p: 0, nth: 1, wfile: null, ci: false, ml: false };
        for (;;) {
          const ch = script[i];
          if (ch === "g") s.g = true;
          else if (ch === "p") {
            if (s.p) fail("multiple `p' options to `s' command");
            s.p = 1;
          } else if (ch === "i" || ch === "I") s.ci = true;
          else if (ch === "m" || ch === "M") s.ml = true;
          else if (ch === "e") fail("unknown option to `s'");
          else if (ch !== undefined && ch >= "0" && ch <= "9") {
            s.nth = readNum();
            if (s.nth === 0) fail("number option to `s' command may not be zero");
            continue;
          } else if (ch === "w") {
            i++;
            s.wfile = readFilename();
            wfiles.add(s.wfile);
            break;
          } else if (ch === undefined || /[\s;}#]/.test(ch)) {
            endCmd();
            break;
          } else {
            i++;
            fail("unknown option to `s'");
          }
          i++;
        }
        s.re = compileRe(reSrc, (s.ci ? "i" : "") + (s.ml ? "m" : ""));
        s.repl = parseRepl(repl);
        const maxRef = Math.max(-1, ...s.repl.filter((p) => p.grp !== undefined).map((p) => p.grp));
        if (!s.re.empty && maxRef > s.re.groups) fail(`invalid reference \\${maxRef} on \`s' command's RHS`);
        instr.s = s;
        break;
      }
      default:
        fail(`unknown command: \`${c}'`);
    }
    ins.push(instr);
  }
  if (stack.length) throw new CmdError("sed: -e expression #1, char 0: unmatched `{'", 1);
  for (const instr of ins) {
    if ((instr.cmd === "b" || instr.cmd === "t" || instr.cmd === "T") && instr.label && !labels.has(instr.label)) {
      throw new CmdError(`sed: can't find label for jump to \`${instr.label}'`, 1);
    }
  }
  return { ins, labels, wfiles };
}

function parseRepl(str) {
  const parts = [];
  const lit = (s) => {
    const last = parts[parts.length - 1];
    if (last && last.lit !== undefined) last.lit += s;
    else parts.push({ lit: s });
  };
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "&") {
      parts.push({ grp: 0 });
      continue;
    }
    if (ch !== "\\") {
      lit(ch);
      continue;
    }
    const nx = str[++i];
    if (nx === undefined) lit("\\");
    else if (nx >= "0" && nx <= "9") parts.push({ grp: Number(nx) });
    else if ("ULEul".includes(nx)) parts.push({ cs: nx });
    else lit({ n: "\n", t: "\t", r: "\r", f: "\f", v: "\v", a: "\x07" }[nx] ?? nx);
  }
  return parts;
}

function expandRepl(parts, m) {
  let out = "";
  let mode = "";
  let once = "";
  const add = (s) => {
    if (!s) return;
    if (mode === "U") s = s.toUpperCase();
    else if (mode === "L") s = s.toLowerCase();
    if (once) {
      s = (once === "u" ? s[0].toUpperCase() : s[0].toLowerCase()) + s.slice(1);
      once = "";
    }
    out += s;
  };
  for (const p of parts) {
    if (p.lit !== undefined) add(p.lit);
    else if (p.grp !== undefined) add(m[p.grp] ?? "");
    else if (p.cs === "U" || p.cs === "L") {
      mode = p.cs;
      once = "";
    } else if (p.cs === "E") {
      mode = "";
      once = "";
    } else once = p.cs;
  }
  return out;
}

function lEscape(s, width) {
  const toks = [];
  const named = { "\\": "\\\\", "\x07": "\\a", "\b": "\\b", "\f": "\\f", "\n": "\\n", "\r": "\\r", "\t": "\\t", "\v": "\\v" };
  for (const ch of s) {
    if (named[ch]) toks.push(named[ch]);
    else if (ch >= " " && ch <= "~") toks.push(ch);
    else for (const b of Buffer.from(ch, "utf8")) toks.push("\\" + b.toString(8).padStart(3, "0"));
  }
  if (!width || width <= 1) return toks.join("") + "$";
  let out = "";
  let col = 0;
  for (const t of toks) {
    if (col + t.length > width - 1) {
      out += "\\\n";
      col = 0;
    }
    out += t;
    col += t.length;
  }
  return out + "$";
}

class Input {
  constructor(sources, sep) {
    this.sources = sources;
    this.sep = sep;
    this.k = -1;
    this.lines = [];
    this.pos = 0;
    this.lastNl = true;
    this.name = "-";
  }
  load() {
    while (this.pos >= this.lines.length && this.k + 1 < this.sources.length) {
      this.k++;
      const src = this.sources[this.k];
      const parts = src.text.split(this.sep);
      let lastNl = true;
      if (parts[parts.length - 1] === "") parts.pop();
      else lastNl = false;
      this.lines = parts;
      this.pos = 0;
      this.fileLastNl = lastNl;
      this.curName = src.name;
    }
  }
  eof() {
    this.load();
    return this.pos >= this.lines.length;
  }
  next() {
    this.load();
    if (this.pos >= this.lines.length) return null;
    const text = this.lines[this.pos++];
    this.name = this.curName;
    this.lastNl = this.pos < this.lines.length || this.fileLastNl;
    return text;
  }
}

async function runStream(prog, input, opts, io, out, wbuf, state) {
  const { ins, labels } = prog;
  const sep = opts.sep;
  let lineNo = state.lineNo;
  let ps = null;
  let append = [];
  let reread = true;
  let tflag = false;
  for (const instr of ins) {
    instr.active = instr.a1?.t === "zero";
    instr.endLine = 0;
  }
  const isLast = () => input.eof();
  const emit = (s, nl = true) => out(s + (nl ? sep : ""));
  const psOut = (s) => emit(s, input.lastNl || !isLast());
  const flush = async () => {
    for (const a of append) {
      if (a.text !== undefined) out(a.text);
      else if (a.file !== undefined) {
        const r = await readInput(io, a.file);
        if (!r.error) out(r.text);
      } else if (a.rline !== undefined) out(a.rline);
    }
    append = [];
  };
  const testRe = (addr) => {
    const re = addr.empty ? state.lastRe : addr.re;
    if (!re) throw new CmdError("sed: no previous regular expression", 1);
    state.lastRe = re;
    re.lastIndex = 0;
    return re.test(ps);
  };
  const one = (a) => {
    switch (a.t) {
      case "n":
        return lineNo === a.n;
      case "$":
        return isLast();
      case "step":
        return a.step <= 0 ? lineNo === a.first : lineNo >= a.first && (lineNo - a.first) % a.step === 0;
      case "re":
        return testRe(a);
      default:
        return false;
    }
  };
  const matches = (instr) => {
    const { a1, a2 } = instr;
    if (!a1) return true;
    if (!a2) return one(a1);
    if (instr.active) {
      switch (a2.t) {
        case "n":
        case "plus": {
          const end = a2.t === "n" ? a2.n : instr.endLine;
          if (lineNo < end) return true;
          instr.active = false;
          return lineNo === end || one(a1);
        }
        case "mult":
          if (a2.n <= 0 || lineNo % a2.n === 0) instr.active = false;
          return true;
        case "$":
          if (isLast()) instr.active = false;
          return true;
        case "re":
          if (testRe(a2)) instr.active = false;
          return true;
        default:
          instr.active = false;
          return true;
      }
    }
    if (!one(a1)) return false;
    switch (a2.t) {
      case "n":
        instr.active = a2.n > lineNo;
        break;
      case "plus":
        instr.endLine = lineNo + a2.n;
        instr.active = a2.n > 0;
        break;
      case "mult":
        instr.active = a2.n > 0 && lineNo % a2.n !== 0;
        break;
      case "$":
        instr.active = !isLast();
        break;
      default:
        instr.active = true;
    }
    return true;
  };
  for (;;) {
    if (reread) {
      ps = input.next();
      if (ps === null) break;
      lineNo++;
      tflag = false;
    }
    reread = true;
    let autoprint = !opts.quiet;
    let quit = null;
    let pc = 0;
    while (pc < ins.length) {
      if (++state.steps > 2_000_000) throw new CmdError("hostctl: the command ran too long and was stopped", 124);
      const instr = ins[pc];
      let hit = matches(instr);
      if (instr.neg) hit = !hit;
      if (!hit) {
        pc = instr.cmd === "{" ? instr.end + 1 : pc + 1;
        continue;
      }
      pc++;
      switch (instr.cmd) {
        case "{":
        case "}":
        case ":":
          break;
        case "=":
          out(`${lineNo}\n`);
          break;
        case "a":
          append.push({ text: instr.text + "\n" });
          break;
        case "i":
          out(instr.text + "\n");
          break;
        case "c":
          if (!instr.a2 || instr.neg || !instr.active) out(instr.text + "\n");
          autoprint = false;
          pc = Infinity;
          break;
        case "d":
          autoprint = false;
          pc = Infinity;
          break;
        case "D": {
          const k = ps.indexOf("\n");
          autoprint = false;
          pc = Infinity;
          if (k >= 0) {
            ps = ps.slice(k + 1);
            reread = false;
          }
          break;
        }
        case "g":
          ps = state.hold;
          break;
        case "G":
          ps += "\n" + state.hold;
          break;
        case "h":
          state.hold = ps;
          break;
        case "H":
          state.hold += "\n" + ps;
          break;
        case "x":
          [ps, state.hold] = [state.hold, ps];
          break;
        case "z":
          ps = "";
          break;
        case "l":
          out(lEscape(ps, instr.num ?? opts.lineWrap) + "\n");
          break;
        case "L":
          break;
        case "F":
          out(input.name + "\n");
          break;
        case "p":
          psOut(ps);
          break;
        case "P": {
          const k = ps.indexOf("\n");
          emit(k >= 0 ? ps.slice(0, k) : ps);
          break;
        }
        case "n":
          if (isLast()) {
            quit = { code: 0 };
            pc = Infinity;
            break;
          }
          if (!opts.quiet) psOut(ps);
          await flush();
          ps = input.next();
          lineNo++;
          break;
        case "N":
          if (isLast()) {
            quit = { code: 0 };
            pc = Infinity;
            break;
          }
          await flush();
          ps += "\n" + input.next();
          lineNo++;
          break;
        case "q":
          quit = { code: instr.num ?? 0 };
          pc = Infinity;
          break;
        case "Q":
          quit = { code: instr.num ?? 0 };
          autoprint = false;
          append = [];
          pc = Infinity;
          break;
        case "b":
          pc = instr.label ? labels.get(instr.label) : Infinity;
          break;
        case "t":
          if (tflag) {
            tflag = false;
            pc = instr.label ? labels.get(instr.label) : Infinity;
          }
          break;
        case "T":
          if (!tflag) pc = instr.label ? labels.get(instr.label) : Infinity;
          else tflag = false;
          break;
        case "r":
          append.push({ file: instr.file });
          break;
        case "R": {
          state.rfiles ??= new Map();
          if (!state.rfiles.has(instr.file)) {
            const r = await readInput(io, instr.file);
            state.rfiles.set(instr.file, r.error ? [] : r.text.split("\n").filter((l, k, a) => k < a.length - 1 || l !== "").map((l) => l + "\n"));
          }
          const rl = state.rfiles.get(instr.file);
          if (rl.length) append.push({ rline: rl.shift() });
          break;
        }
        case "w":
          wbuf(instr.file, ps + "\n");
          break;
        case "W": {
          const k = ps.indexOf("\n");
          wbuf(instr.file, (k >= 0 ? ps.slice(0, k) : ps) + "\n");
          break;
        }
        case "y":
          ps = [...ps].map((ch) => instr.map.get(ch) ?? ch).join("");
          break;
        case "s": {
          const s = instr.s;
          const base = s.re.empty ? state.lastRe : s.re.re;
          if (!base) throw new CmdError("sed: no previous regular expression", 1);
          state.lastRe = base;
          const flags = s.re.empty ? base.flags + (s.ci && !base.flags.includes("i") ? "i" : "") : base.flags;
          const rg = new RegExp(base.source, flags.includes("g") ? flags : flags + "g");
          let count = 0;
          let pos = 0;
          let res = "";
          let did = false;
          let prevEnd = -1;
          let m;
          while ((m = rg.exec(ps)) !== null) {
            const empty = m[0].length === 0;
            if (empty && m.index === prevEnd) {
              rg.lastIndex++;
              if (rg.lastIndex > ps.length) break;
              continue;
            }
            count++;
            if (count >= s.nth) {
              res += ps.slice(pos, m.index) + expandRepl(s.repl, m);
              pos = m.index + m[0].length;
              did = true;
              if (!s.g) break;
            }
            prevEnd = m.index + m[0].length;
            if (empty) {
              rg.lastIndex++;
              if (rg.lastIndex > ps.length) break;
            }
          }
          if (did) {
            ps = res + ps.slice(pos);
            tflag = true;
            if (s.p) psOut(ps);
            if (s.wfile) wbuf(s.wfile, ps + "\n");
          }
          break;
        }
        default:
          break;
      }
    }
    if (autoprint) psOut(ps);
    await flush();
    if (quit) {
      state.lineNo = lineNo;
      return quit;
    }
  }
  state.lineNo = lineNo;
  return null;
}

function tmpName() {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let s = "sed";
  for (let k = 0; k < 6; k++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

export async function runSed(args, io) {
  if (args.includes("--help")) {
    io.out("Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...\n\n  -n, --quiet, --silent\n  -e script, --expression=script\n  -f script-file, --file=script-file\n  -i[SUFFIX], --in-place[=SUFFIX]\n  -E, -r, --regexp-extended\n  -s, --separate\n  -z, --null-data\n");
    return 0;
  }
  if (args.includes("--version")) {
    io.out("sed (GNU sed) 4.9\n");
    return 0;
  }
  const { o, all, rest } = getopt(
    "sed",
    args,
    "ne:f:i::Erszul:",
    {
      quiet: "n",
      silent: "n",
      "expression=": "e",
      "file=": "f",
      "in-place=?": "i",
      "regexp-extended": "E",
      separate: "s",
      "null-data": "z",
      unbuffered: "u",
      "line-length=": "l",
      posix: "posix",
      debug: "debug",
      sandbox: "sandbox",
      "follow-symlinks": "follow",
    },
    { usageCode: 1 },
  );
  const chunks = [];
  const order = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === "--") break;
    if (a === "-e" || a === "--expression") order.push(["e", args[++k]]);
    else if (a.startsWith("--expression=")) order.push(["e", a.slice(13)]);
    else if (a === "-f" || a === "--file") order.push(["f", args[++k]]);
    else if (a.startsWith("--file=")) order.push(["f", a.slice(7)]);
    else if (/^-[^-]/.test(a)) {
      for (let j = 1; j < a.length; j++) {
        const ch = a[j];
        if (ch === "i") break;
        if (ch === "e" || ch === "f" || ch === "l") {
          const val = j + 1 < a.length ? a.slice(j + 1) : args[++k];
          if (ch !== "l") order.push([ch, val]);
          break;
        }
      }
    }
  }
  for (const [kind, val] of order) {
    if (kind === "e") chunks.push(val);
    else {
      const r = await readInput(io, val);
      if (r.error) throw new CmdError(`sed: couldn't open file ${val}: ${r.error}`, 1);
      chunks.push(r.text.replace(/\n$/, ""));
    }
  }
  const files = [...rest];
  if (!all.e && !all.f) {
    if (!files.length) throw new CmdError("Usage: sed [OPTION]... {script-only-if-no-other-script} [input-file]...", 1);
    chunks.push(files.shift());
  }
  const extended = !!(o.E || o.r);
  const prog = parseScript(chunks.join("\n"), extended);
  const opts = {
    quiet: !!o.n || !!prog.ins.quietFromScript,
    sep: o.z ? "\0" : "\n",
    lineWrap: o.l !== undefined ? Number(o.l) : 70,
  };
  const inPlace = o.i !== undefined;
  const suffix = typeof o.i === "string" ? o.i : "";
  const separate = inPlace || !!o.s;
  const wdata = new Map();
  for (const f of prog.wfiles) wdata.set(f, "");
  const wbuf = (f, s) => {
    if (f === "/dev/stdout") io.out(s);
    else if (f === "/dev/stderr") io.err(s);
    else wdata.set(f, (wdata.get(f) ?? "") + s);
  };
  const state = { hold: "", lastRe: null, lineNo: 0, steps: 0 };
  let code = 0;
  const finishW = () => {
    for (const [f, text] of wdata) {
      if (f === "/dev/stdout" || f === "/dev/stderr") continue;
      const path = io.abs(f);
      const err = io.sys.fs.writeError(path, io.ctx) || io.sys.fs.write(path, text, io.ctx);
      if (err) {
        io.err(`sed: couldn't open file ${f}: ${err}\n`);
        code = 4;
      }
    }
  };

  if (inPlace) {
    if (!files.length) throw new CmdError("sed: no input files", 1);
    const fs = io.sys.fs;
    for (const f of files) {
      const path = io.abs(f);
      const st = fs.stat(path);
      if (!st) {
        const denied = fs.readError(dirOf(path), io.ctx);
        io.err(`sed: can't read ${f}: ${denied || "No such file or directory"}\n`);
        code = 2;
        continue;
      }
      if (st.type === "dir") {
        io.err(`sed: couldn't edit ${f}: not a regular file\n`);
        code = 4;
        continue;
      }
      const r = await readInput(io, f);
      if (r.error) {
        io.err(`sed: can't read ${f}: ${r.error}\n`);
        code = 2;
        continue;
      }
      const dir = dirOf(path);
      const tmp = `${dir === "/" ? "" : dir}/${tmpName()}`;
      if (fs.canModify(tmp, io.ctx)) {
        io.err(`sed: couldn't open temporary file ${tmp}: Permission denied\n`);
        return 4;
      }
      let buf = "";
      state.lineNo = 0;
      state.rfiles = null;
      const quit = await runStream(prog, new Input([{ name: f, text: r.text }], opts.sep), opts, io, (s) => (buf += s), wbuf, state);
      if (suffix) {
        const bak = suffix.includes("*") ? (suffix.includes("/") ? io.abs(suffix.replace(/\*/g, baseOf(path))) : normPath(`${dir}/${suffix.replace(/\*/g, baseOf(path))}`)) : path + suffix;
        const res = fs.copy(path, bak, io.ctx, { preserve: true });
        if (res.error) {
          io.err(`sed: cannot rename ${f}: ${res.error}\n`);
          return 4;
        }
      }
      const err = fs.write(path, buf, io.ctx);
      if (err) {
        io.err(`sed: couldn't flush ${tmp}: ${err}\n`);
        return 4;
      }
      if (quit) {
        finishW();
        return quit.code;
      }
    }
    finishW();
    return code;
  }

  const sources = [];
  for (const f of files.length ? files : ["-"]) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(r.dir ? `sed: read error on ${f}: Is a directory\n` : `sed: can't read ${f}: ${r.error}\n`);
      code = 2;
      continue;
    }
    sources.push({ name: f, text: r.text });
  }
  const groups = separate ? sources.map((s) => [s]) : [sources];
  for (const g of groups) {
    if (separate) {
      state.lineNo = 0;
      state.rfiles = null;
    }
    const quit = await runStream(prog, new Input(g, opts.sep), opts, io, io.out, wbuf, state);
    if (quit) {
      finishW();
      return quit.code;
    }
  }
  finishW();
  return code;
}
