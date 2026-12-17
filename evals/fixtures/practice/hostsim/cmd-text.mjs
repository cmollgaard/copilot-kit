// Text-processing commands for the host simulator.
import { createHash } from "node:crypto";
import { posixToJs, makeRegex, unescapeC, cformat, toLines } from "./text.mjs";
import { globToRegex } from "./shell.mjs";
import { CmdError, getopt, readInput, writeFile, blockForever } from "./cmdutil.mjs";
import { baseOf } from "./vfs.mjs";

const joinLines = (a) => (a.length ? a.join("\n") + "\n" : "");

function splitKeep(text) {
  const ls = text.split("\n");
  const trailing = ls[ls.length - 1] === "";
  if (trailing) ls.pop();
  return { ls, trailing };
}

async function echo(args, io) {
  let n = false;
  let e = false;
  let k = 0;
  while (k < args.length && /^-[neE]+$/.test(args[k])) {
    for (const c of args[k].slice(1)) {
      if (c === "n") n = true;
      else e = c === "e";
    }
    k++;
  }
  let s = args.slice(k).join(" ");
  if (e) {
    const r = unescapeC(s, { octalPrefix: true });
    if (r.stop) {
      io.out(r.text);
      return 0;
    }
    s = r.text;
  }
  io.out(n ? s : s + "\n");
  return 0;
}

async function printf(args, io) {
  let k = 0;
  let varName = null;
  if (args[0] === "-v") {
    varName = args[1];
    k = 2;
  }
  if (args[k] === "--") k++;
  if (k >= args.length) {
    io.err("printf: usage: printf [-v var] format [arguments]\n");
    return 2;
  }
  const fmt = unescapeC(args[k]).text;
  let bad = false;
  const num = (v) => {
    if (v === undefined) return 0;
    const s = String(v).trim();
    if (s === "") return 0;
    if (/^[-+]?\d+$/.test(s)) return Number(s);
    if (/^[-+]?0[xX][0-9a-fA-F]+$/.test(s)) return parseInt(s, 16);
    if (/^['"]/.test(s)) return s.length > 1 ? s.charCodeAt(1) : 0;
    if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return Number(s);
    io.err(`bash: printf: ${s}: invalid number\n`);
    bad = true;
    const m = /^[-+]?\d+/.exec(s);
    return m ? Number(m[0]) : 0;
  };
  const out = cformat(fmt, args.slice(k + 1), { num, str: (v) => String(v ?? ""), reuse: true });
  if (varName) io.ctx.st.env[varName] = out;
  else io.out(out);
  return bad ? 1 : 0;
}

async function cat(args, io) {
  const { o, rest } = getopt("cat", args, "nbsAETvteu", {
    number: "n",
    "number-nonblank": "b",
    "squeeze-blank": "s",
    "show-all": "A",
    "show-ends": "E",
    "show-tabs": "T",
    "show-nonprinting": "v",
  });
  let n = 0;
  let code = 0;
  const files = rest.length ? rest : ["-"];
  for (const f of files) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`${io.name === "cat" ? "cat" : io.name}: ${f}: ${r.error}\n`);
      code = 1;
      continue;
    }
    let t = r.text;
    if (o.n || o.b || o.s || o.A || o.E || o.T || o.e || o.t) {
      let { ls, trailing } = splitKeep(t);
      if (o.s) ls = ls.filter((l, i) => !(l === "" && ls[i - 1] === ""));
      ls = ls.map((l) => {
        const blank = l === "";
        if (o.A || o.T || o.t) l = l.replace(/\t/g, "^I");
        if (o.A || o.E || o.e) l += "$";
        if (o.b ? !blank : o.n) l = String(++n).padStart(6) + "\t" + l;
        return l;
      });
      t = ls.join("\n") + (trailing ? "\n" : "");
    }
    io.out(t);
  }
  return code;
}

function numArgs(args, flag = "-n") {
  return args.flatMap((a) => (/^-\d+$/.test(a) ? [flag, a.slice(1)] : [a]));
}

async function head(args, io) {
  const { o, rest } = getopt("head", numArgs(args), "n:c:qvz", { "lines=": "n", "bytes=": "c", quiet: "q", silent: "q", verbose: "v" });
  const files = rest.length ? rest : ["-"];
  let code = 0;
  const multi = (files.length > 1 && !o.q) || o.v;
  let first = true;
  for (const f of files) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`head: cannot open '${f}' for reading: ${r.error}\n`);
      code = 1;
      continue;
    }
    if (multi) io.out(`${first ? "" : "\n"}==> ${f === "-" ? "standard input" : f} <==\n`);
    first = false;
    if (o.c !== undefined) {
      const n = parseInt(o.c, 10);
      if (Number.isNaN(n)) throw new CmdError(`head: invalid number of bytes: '${o.c}'`);
      io.out(n < 0 ? r.text.slice(0, Math.max(0, r.text.length + n)) : r.text.slice(0, n));
      continue;
    }
    const n = o.n === undefined ? 10 : parseInt(o.n, 10);
    if (Number.isNaN(n)) throw new CmdError(`head: invalid number of lines: '${o.n}'`);
    const { ls, trailing } = splitKeep(r.text);
    const take = n < 0 ? ls.slice(0, Math.max(0, ls.length + n)) : ls.slice(0, n);
    const all = take.length === ls.length;
    io.out(take.join("\n") + (take.length && (!all || trailing) ? "\n" : ""));
  }
  return code;
}

function tailText(text, o) {
  if (o.c !== undefined) {
    const s = String(o.c);
    const n = parseInt(s.replace(/^\+/, ""), 10);
    return s.startsWith("+") ? text.slice(Math.max(0, n - 1)) : text.slice(Math.max(0, text.length - n));
  }
  const s = String(o.n ?? "10");
  const n = parseInt(s.replace(/^[+-]/, ""), 10);
  if (Number.isNaN(n)) throw new CmdError(`tail: invalid number of lines: '${s}'`);
  const { ls, trailing } = splitKeep(text);
  const take = s.startsWith("+") ? ls.slice(Math.max(0, n - 1)) : n === 0 ? [] : ls.slice(-n);
  return take.length ? take.join("\n") + (trailing ? "\n" : "") : "";
}

async function tail(args, io) {
  const pre = args.flatMap((a) => (/^-\d+$/.test(a) ? ["-n", a.slice(1)] : /^\+\d+$/.test(a) ? ["-n", a] : [a]));
  const { o, rest } = getopt("tail", pre, "n:c:fFqvs:z", {
    "lines=": "n",
    "bytes=": "c",
    "follow=?": "f",
    quiet: "q",
    silent: "q",
    verbose: "v",
    retry: "retry",
    "pid=": "pid",
    "sleep-interval=": "s",
  });
  const files = rest.length ? rest : ["-"];
  let code = 0;
  const multi = (files.length > 1 && !o.q) || o.v;
  let first = true;
  const seen = new Map();
  for (const f of files) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`tail: cannot open '${f}' for reading: ${r.error}\n`);
      code = 1;
      continue;
    }
    if (multi) io.out(`${first ? "" : "\n"}==> ${f === "-" ? "standard input" : f} <==\n`);
    first = false;
    io.out(tailText(r.text, o));
    seen.set(f, r.text.length);
  }
  if ((o.f || o.F) && rest.length) {
    return blockForever(io, {
      onAdvance: async () => {
        for (const f of rest) {
          const r = await readInput(io, f);
          if (r.error || !seen.has(f)) continue;
          if (r.text.length > seen.get(f)) io.out(r.text.slice(seen.get(f)));
        }
      },
    });
  }
  return code;
}

async function wc(args, io) {
  const { o, rest } = getopt("wc", args, "lwcmL", { lines: "l", words: "w", bytes: "c", chars: "m", "max-line-length": "L" });
  let sel = ["l", "w", "m", "c", "L"].filter((k) => o[k]);
  if (!sel.length) sel = ["l", "w", "c"];
  const files = rest.length ? rest : ["-"];
  const rows = [];
  let code = 0;
  const tot = { l: 0, w: 0, c: 0, m: 0, L: 0 };
  for (const f of files) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`wc: ${f}: ${r.error}\n`);
      code = 1;
      continue;
    }
    const t = r.text;
    const c = {
      l: (t.match(/\n/g) || []).length,
      w: (t.match(/\S+/g) || []).length,
      c: r.entry && r.entry.c === undefined ? r.entry.s ?? 0 : Buffer.byteLength(t),
      m: [...t].length,
      L: Math.max(0, ...t.split("\n").map((x) => x.length)),
    };
    for (const k in tot) tot[k] = k === "L" ? Math.max(tot[k], c[k]) : tot[k] + c[k];
    rows.push([c, rest.length ? f : ""]);
  }
  if (files.length > 1) rows.push([tot, "total"]);
  const nums = rows.flatMap(([c]) => sel.map((k) => String(c[k])));
  let w = Math.max(1, ...nums.map((s) => s.length));
  if (sel.length > 1 && !rest.length) w = Math.max(w, 7);
  if (sel.length === 1 && rows.length === 1) w = 0;
  for (const [c, name] of rows) io.out(sel.map((k) => String(c[k]).padStart(w)).join(" ") + (name ? " " + name : "") + "\n");
  return code;
}

// ------------------------------------------------------------------ sort

function fieldBounds(line, sep) {
  const b = [];
  if (sep !== undefined) {
    let s = 0;
    for (;;) {
      const i = line.indexOf(sep, s);
      if (i < 0) {
        b.push([s, line.length]);
        break;
      }
      b.push([s, i]);
      s = i + 1;
    }
    return b;
  }
  const re = /[ \t]*[^ \t]+/g;
  let m;
  while ((m = re.exec(line))) b.push([m.index, m.index + m[0].length]);
  if (!b.length) b.push([0, line.length]);
  return b;
}

function extractKey(line, k, sep, globalBlanks) {
  const b = fieldBounds(line, sep);
  const blanks = k.flags ? k.flags.includes("b") : globalBlanks;
  let start;
  if (k.f1 > b.length) start = line.length;
  else {
    start = b[k.f1 - 1][0];
    if (blanks || sep === undefined) {
      if (blanks) while (start < b[k.f1 - 1][1] && /[ \t]/.test(line[start])) start++;
    }
    start = Math.min(start + k.c1 - 1, b[k.f1 - 1][1]);
  }
  let end = line.length;
  if (k.f2 !== null && k.f2 <= b.length) {
    const [fs, fe] = b[k.f2 - 1];
    end = k.c2 === 0 ? fe : Math.min(fs + k.c2, fe);
  }
  return line.slice(start, Math.max(start, end));
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function numPrefix(s) {
  const m = /^[ \t]*(-?(?:\d+\.?\d*|\.\d+))/.exec(s);
  return m ? Number(m[1]) : 0;
}

function humanVal(s) {
  const m = /^[ \t]*(-?(?:\d+\.?\d*|\.\d+))([KMGTPEZY]?)/i.exec(s);
  if (!m) return 0;
  const mult = " KMGTPEZY".indexOf((m[2] || " ").toUpperCase());
  return Number(m[1]) * 1024 ** Math.max(0, mult);
}

function versionCmp(a, b) {
  const ta = a.match(/\d+|\D+/g) || [];
  const tb = b.match(/\d+|\D+/g) || [];
  for (let i = 0; i < Math.max(ta.length, tb.length); i++) {
    const x = ta[i];
    const y = tb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const dx = /^\d/.test(x);
    const dy = /^\d/.test(y);
    if (dx && dy) {
      const d = Number(x) - Number(y);
      if (d) return d < 0 ? -1 : 1;
    } else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

const byteCmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function compareBy(a, b, fl) {
  if (fl.includes("d")) {
    a = a.replace(/[^ \tA-Za-z0-9]/g, "");
    b = b.replace(/[^ \tA-Za-z0-9]/g, "");
  }
  if (fl.includes("f")) {
    a = a.toUpperCase();
    b = b.toUpperCase();
  }
  if (fl.includes("n")) return Math.sign(numPrefix(a) - numPrefix(b));
  if (fl.includes("g")) {
    const x = parseFloat(a);
    const y = parseFloat(b);
    const nx = Number.isNaN(x) ? -Infinity : x;
    const ny = Number.isNaN(y) ? -Infinity : y;
    return nx === ny ? 0 : nx < ny ? -1 : 1;
  }
  if (fl.includes("h")) return Math.sign(humanVal(a) - humanVal(b));
  if (fl.includes("V")) return versionCmp(a, b);
  if (fl.includes("M")) return Math.sign(MONTHS.indexOf(a.trim().slice(0, 3).toUpperCase()) - MONTHS.indexOf(b.trim().slice(0, 3).toUpperCase()));
  return byteCmp(a, b);
}

async function sort(args, io) {
  const { o, all, rest } = getopt(
    "sort",
    args,
    "nrk:t:uhVfbdgMso:cCzRT:S:",
    {
      "numeric-sort": "n",
      reverse: "r",
      "key=": "k",
      "field-separator=": "t",
      unique: "u",
      "human-numeric-sort": "h",
      "version-sort": "V",
      "ignore-case": "f",
      "ignore-leading-blanks": "b",
      "dictionary-order": "d",
      "general-numeric-sort": "g",
      "month-sort": "M",
      stable: "s",
      "output=": "o",
      check: "c",
      "parallel=": "parallel",
      "buffer-size=": "S",
      "temporary-directory=": "T",
      "random-sort": "R",
      "zero-terminated": "z",
    },
    { usageCode: 2 },
  );
  const sep = o.t;
  if (sep !== undefined && sep.length !== 1) throw new CmdError(`sort: multi-character tab '${sep}'`, 2);
  const gflags = ["n", "r", "h", "V", "f", "b", "d", "g", "M"].filter((f) => o[f]).join("");
  const keys = (all.k || []).map((spec) => {
    const m = /^(\d+)(?:\.(\d+))?([bdfghiMnRrV]*)(?:,(\d+)(?:\.(\d+))?([bdfghiMnRrV]*))?$/.exec(spec);
    if (!m || m[1] === "0") throw new CmdError(`sort: invalid number at field start: invalid count at start of '${spec}'`, 2);
    const flags = m[3] + (m[6] ?? "");
    return { f1: +m[1], c1: m[2] ? +m[2] : 1, f2: m[4] ? +m[4] : null, c2: m[5] ? +m[5] : 0, flags: flags || null };
  });
  if (!keys.length) keys.push({ f1: 1, c1: 1, f2: null, c2: 0, flags: null, whole: true });
  let text = "";
  const files = rest.length ? rest : ["-"];
  for (const f of files) {
    const r = await readInput(io, f);
    if (r.error) throw new CmdError(`sort: cannot read: ${f}: ${r.error}`, 2);
    text += r.text && !r.text.endsWith("\n") ? r.text + "\n" : r.text;
  }
  const lines = toLines(text);
  const keyCmp = (a, b) => {
    for (const k of keys) {
      const fl = k.flags ?? gflags;
      const ka = k.whole ? a : extractKey(a, k, sep, o.b);
      const kb = k.whole ? b : extractKey(b, k, sep, o.b);
      let r = compareBy(ka, kb, fl);
      if (fl.includes("r")) r = -r;
      if (r) return r;
    }
    return 0;
  };
  const cmp = (a, b) => {
    const r = keyCmp(a, b);
    if (r || o.s || o.u) return r;
    const x = byteCmp(a, b);
    return o.r ? -x : x;
  };
  if (o.c || o.C) {
    for (let i = 1; i < lines.length; i++) {
      const r = cmp(lines[i - 1], lines[i]);
      if (r > 0 || (o.u && r === 0)) {
        if (o.c) io.err(`sort: ${files[0] === "-" ? "-" : files[0]}:${i + 1}: disorder: ${lines[i]}\n`);
        return 1;
      }
    }
    return 0;
  }
  let sorted = lines.map((l, i) => [l, i]).sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1]).map((x) => x[0]);
  if (o.u) sorted = sorted.filter((l, i) => i === 0 || keyCmp(sorted[i - 1], l) !== 0);
  const out = joinLines(sorted);
  if (o.o) {
    const err = writeFile(io, io.abs(o.o), out);
    if (err) throw new CmdError(`sort: open failed: ${o.o}: ${err}`, 2);
    return 0;
  }
  io.out(out);
  return 0;
}

async function uniq(args, io) {
  const { o, rest } = getopt("uniq", args, "cdDuif:s:w:z", {
    count: "c",
    repeated: "d",
    unique: "u",
    "ignore-case": "i",
    "skip-fields=": "f",
    "skip-chars=": "s",
    "check-chars=": "w",
    "all-repeated=?": "D",
  });
  const r = await readInput(io, rest[0] ?? "-");
  if (r.error) throw new CmdError(`uniq: ${rest[0]}: ${r.error}`);
  const ls = toLines(r.text);
  const key = (l) => {
    let s = l;
    if (o.f) s = s.replace(new RegExp(`^(?:[ \\t]*[^ \\t]+){${parseInt(o.f, 10)}}`), "");
    if (o.s) s = s.slice(parseInt(o.s, 10));
    if (o.w) s = s.slice(0, parseInt(o.w, 10));
    return o.i ? s.toLowerCase() : s;
  };
  const groups = [];
  for (const l of ls) {
    const g = groups[groups.length - 1];
    if (g && key(g.lines[0]) === key(l)) g.lines.push(l);
    else groups.push({ lines: [l] });
  }
  const out = [];
  for (const g of groups) {
    const n = g.lines.length;
    if (o.d && n < 2) continue;
    if (o.u && n > 1) continue;
    if (o.D) {
      if (n > 1) out.push(...g.lines);
      continue;
    }
    out.push(o.c ? `${String(n).padStart(7)} ${g.lines[0]}` : g.lines[0]);
  }
  const text = joinLines(out);
  if (rest[1]) {
    const err = writeFile(io, io.abs(rest[1]), text);
    if (err) throw new CmdError(`uniq: ${rest[1]}: ${err}`);
    return 0;
  }
  io.out(text);
  return 0;
}

function parseList(spec, what) {
  const ranges = [];
  for (const part of spec.split(",")) {
    const m = /^(\d*)(-?)(\d*)$/.exec(part);
    if (!m || (!m[1] && !m[3]) || part === "") throw new CmdError(`cut: invalid ${what} value '${part}'\nTry 'cut --help' for more information.`);
    const lo = m[1] ? +m[1] : 1;
    const hi = m[2] ? (m[3] ? +m[3] : Infinity) : lo;
    if (lo === 0 || hi === 0) throw new CmdError(`cut: ${what}s are numbered from 1\nTry 'cut --help' for more information.`);
    if (hi < lo) throw new CmdError(`cut: invalid decreasing range\nTry 'cut --help' for more information.`);
    ranges.push([lo, hi]);
  }
  return ranges;
}

async function cut(args, io) {
  const { o, rest } = getopt("cut", args, "b:c:d:f:snz", {
    "bytes=": "b",
    "characters=": "c",
    "delimiter=": "d",
    "fields=": "f",
    "only-delimited": "s",
    "output-delimiter=": "od",
    complement: "complement",
  });
  const list = o.f ?? o.c ?? o.b;
  if (list === undefined) throw new CmdError("cut: you must specify a list of bytes, characters, or fields\nTry 'cut --help' for more information.");
  const ranges = parseList(list, o.f !== undefined ? "field" : "byte/character");
  const inR = (i) => ranges.some(([lo, hi]) => i >= lo && i <= hi) !== !!o.complement;
  const d = o.d ?? "\t";
  if (o.f !== undefined && d.length !== 1) throw new CmdError("cut: the delimiter must be a single character\nTry 'cut --help' for more information.");
  let code = 0;
  const out = [];
  for (const f of rest.length ? rest : ["-"]) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`cut: ${f}: ${r.error}\n`);
      code = 1;
      continue;
    }
    for (const line of toLines(r.text)) {
      if (o.f !== undefined) {
        if (!line.includes(d)) {
          if (!o.s) out.push(line);
          continue;
        }
        out.push(
          line
            .split(d)
            .filter((_, i) => inR(i + 1))
            .join(o.od ?? d),
        );
      } else out.push([...line].filter((_, i) => inR(i + 1)).join(""));
    }
  }
  io.out(joinLines(out));
  return code;
}

const TR_CLASSES = (() => {
  const range = (a, b) => Array.from({ length: b.charCodeAt(0) - a.charCodeAt(0) + 1 }, (_, i) => String.fromCharCode(a.charCodeAt(0) + i));
  const upper = range("A", "Z");
  const lower = range("a", "z");
  const digit = range("0", "9");
  const punct = [...range("!", "/"), ...range(":", "@"), ...range("[", "`"), ...range("{", "~")];
  return {
    upper,
    lower,
    digit,
    alpha: [...upper, ...lower],
    alnum: [...digit, ...upper, ...lower],
    space: [" ", "\t", "\n", "\r", "\f", "\v"],
    blank: [" ", "\t"],
    punct,
    xdigit: [...digit, ...range("A", "F"), ...range("a", "f")],
    cntrl: [...Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)), "\x7f"],
    print: range(" ", "~"),
    graph: range("!", "~"),
  };
})();

function trSet(spec, isSet2) {
  let i = 0;
  const out = [];
  const readChar = () => {
    const c = spec[i];
    if (c === "\\" && i + 1 < spec.length) {
      const n = spec[i + 1];
      const map = { n: "\n", t: "\t", r: "\r", "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v" };
      if (n in map) {
        i += 2;
        return map[n];
      }
      const m = /^[0-7]{1,3}/.exec(spec.slice(i + 1));
      if (m) {
        i += 1 + m[0].length;
        return String.fromCharCode(parseInt(m[0], 8));
      }
      i += 2;
      return n;
    }
    i++;
    return c;
  };
  while (i < spec.length) {
    if (spec.startsWith("[:", i)) {
      const end = spec.indexOf(":]", i + 2);
      const cls = end > 0 ? TR_CLASSES[spec.slice(i + 2, end)] : null;
      if (cls) {
        out.push(...cls);
        i = end + 2;
        continue;
      }
    }
    if (isSet2) {
      const m = /^\[(.)\*(\d*)\]/.exec(spec.slice(i));
      if (m) {
        out.push({ repeat: m[1], n: m[2] ? parseInt(m[2], 10) : 0 });
        i += m[0].length;
        continue;
      }
    }
    const c = readChar();
    if (spec[i] === "-" && i + 1 < spec.length) {
      i++;
      const e = readChar();
      for (let x = c.charCodeAt(0); x <= e.charCodeAt(0); x++) out.push(String.fromCharCode(x));
      continue;
    }
    out.push(c);
  }
  return out;
}

async function tr(args, io) {
  const { o, rest } = getopt("tr", args, "cCdst", { complement: "c", delete: "d", "squeeze-repeats": "s", "truncate-set1": "t" });
  if (!rest.length) throw new CmdError("tr: missing operand\nTry 'tr --help' for more information.");
  let set1 = trSet(rest[0], false);
  if (o.c || o.C) {
    const has = new Set(set1);
    set1 = Array.from({ length: 256 }, (_, i) => String.fromCharCode(i)).filter((c) => !has.has(c));
  }
  const text = await io.stdin();
  let out = "";
  if (o.d) {
    const del = new Set(set1);
    for (const ch of text) if (!del.has(ch)) out += ch;
    if (o.s && rest[1] !== undefined) out = squeeze(out, new Set(trSet(rest[1], true).filter((x) => typeof x === "string")));
    io.out(out);
    return 0;
  }
  if (rest[1] === undefined) {
    if (!o.s) throw new CmdError(`tr: missing operand after '${rest[0]}'\nTwo strings must be given when translating.\nTry 'tr --help' for more information.`);
    io.out(squeeze(text, new Set(set1)));
    return 0;
  }
  const raw2 = trSet(rest[1], true);
  const fixed = raw2.reduce((n, x) => n + (typeof x === "string" ? 1 : x.n), 0);
  const set2 = [];
  for (const x of raw2) {
    if (typeof x === "string") set2.push(x);
    else set2.push(...Array(x.n || Math.max(0, set1.length - fixed)).fill(x.repeat));
  }
  if (!set2.length) throw new CmdError("tr: when not truncating set1, string2 must be non-empty");
  const map = new Map();
  set1.forEach((c, i) => {
    if (o.t && i >= set2.length) return;
    map.set(c, set2[Math.min(i, set2.length - 1)]);
  });
  for (const ch of text) out += map.has(ch) ? map.get(ch) : ch;
  if (o.s) out = squeeze(out, new Set(set2));
  io.out(out);
  return 0;
}

function squeeze(s, set) {
  let out = "";
  for (const ch of s) if (!(set.has(ch) && out.endsWith(ch))) out += ch;
  return out;
}

async function column(args, io) {
  const { o, rest } = getopt("column", args, "ts:o:nxc:N:R:eJ", { table: "t", "separator=": "s", "output-separator=": "o", "table-columns=": "N" });
  let text = "";
  for (const f of rest.length ? rest : ["-"]) {
    const r = await readInput(io, f);
    if (r.error) throw new CmdError(`column: ${f}: ${r.error}`);
    text += r.text;
  }
  if (!o.t) {
    io.out(text);
    return 0;
  }
  const esc = (s) => s.replace(/[\\\]^-]/g, "\\$&");
  const splitRe = o.s ? new RegExp(`[${esc(o.s)}]${o.n ? "" : "+"}`) : /[ \t]+/;
  const rows = toLines(text)
    .filter((l) => l.trim() !== "")
    .map((l) => (o.s ? l : l.trim()).split(splitRe));
  const w = [];
  for (const r of rows) r.forEach((c, i) => (w[i] = Math.max(w[i] ?? 0, c.length)));
  const sep = o.o ?? "  ";
  io.out(joinLines(rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(w[i]))).join(sep))));
  return 0;
}

async function simpleMap(args, io, fn) {
  let code = 0;
  for (const f of args.filter((a) => a === "-" || !a.startsWith("-")).length ? args.filter((a) => a === "-" || !a.startsWith("-")) : ["-"]) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`${io.name}: ${f}: ${r.error}\n`);
      code = 1;
      continue;
    }
    io.out(fn(r.text));
  }
  return code;
}

async function nl(args, io) {
  const { o, rest } = getopt("nl", args, "b:w:s:n:v:i:", { "body-numbering=": "b", "number-width=": "w", "number-separator=": "s", "number-format=": "n" });
  const all = o.b === "a";
  const w = o.w ? +o.w : 6;
  const sep = o.s ?? "\t";
  let n = o.v ? +o.v : 1;
  return simpleMap(rest, io, (t) =>
    joinLines(
      toLines(t).map((l) => {
        if (!all && l.trim() === "") return " ".repeat(w) + (o.s === undefined ? "" : "") + l;
        const num = o.n === "ln" ? String(n).padEnd(w) : o.n === "rz" ? String(n).padStart(w, "0") : String(n).padStart(w);
        n++;
        return num + sep + l;
      }),
    ),
  );
}

async function tee(args, io) {
  const { o, rest } = getopt("tee", args, "aip", { append: "a", "ignore-interrupts": "i", "output-error=?": "p" });
  const t = await io.stdin();
  let code = 0;
  for (const f of rest) {
    const err = writeFile(io, io.abs(f), t, { append: !!o.a });
    if (err) {
      io.err(`tee: ${f}: ${err}\n`);
      code = 1;
    }
  }
  io.out(t);
  return code;
}

// ------------------------------------------------------------------ diff

export function diffOps(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const ops = [];
  for (let i = 0; i < pre; i++) ops.push({ t: "=", a: i, b: i });
  const n = A.length;
  const m = B.length;
  if (n * m > 4e6) {
    for (let i = 0; i < n; i++) ops.push({ t: "-", a: pre + i });
    for (let j = 0; j < m; j++) ops.push({ t: "+", b: pre + j });
  } else {
    const W = m + 1;
    const dp = new Int32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      if (i < n && j < m && A[i] === B[j]) {
        ops.push({ t: "=", a: pre + i++, b: pre + j++ });
      } else if (j >= m || (i < n && dp[(i + 1) * W + j] >= dp[i * W + j + 1])) ops.push({ t: "-", a: pre + i++ });
      else ops.push({ t: "+", b: pre + j++ });
    }
  }
  for (let k = 0; k < suf; k++) ops.push({ t: "=", a: a.length - suf + k, b: b.length - suf + k });
  return ops;
}

function unifiedHunks(a, b, ops, ctxN) {
  const changes = [];
  ops.forEach((op, i) => op.t !== "=" && changes.push(i));
  if (!changes.length) return "";
  const groups = [];
  let cur = null;
  for (const i of changes) {
    if (cur && i - cur.end <= 2 * ctxN + 1) cur.end = i;
    else groups.push((cur = { start: i, end: i }));
  }
  let out = "";
  for (const g of groups) {
    const s = Math.max(0, g.start - ctxN);
    const e = Math.min(ops.length - 1, g.end + ctxN);
    const slice = ops.slice(s, e + 1);
    let aStart = null;
    let bStart = null;
    let aLen = 0;
    let bLen = 0;
    let body = "";
    for (const op of slice) {
      if (op.t === "=") {
        aStart ??= op.a;
        bStart ??= op.b;
        aLen++;
        bLen++;
        body += " " + a[op.a] + "\n";
      } else if (op.t === "-") {
        aStart ??= op.a;
        aLen++;
        body += "-" + a[op.a] + "\n";
      } else {
        bStart ??= op.b;
        bLen++;
        body += "+" + b[op.b] + "\n";
      }
    }
    if (aStart === null) {
      const prev = ops.slice(0, s).reverse().find((op) => op.a !== undefined);
      aStart = prev ? prev.a + 1 : 0;
    }
    if (bStart === null) {
      const prev = ops.slice(0, s).reverse().find((op) => op.b !== undefined);
      bStart = prev ? prev.b + 1 : 0;
    }
    const rng = (st, len) => (len === 1 ? `${st + 1}` : `${len === 0 ? st : st + 1},${len}`);
    out += `@@ -${rng(aStart, aLen)} +${rng(bStart, bLen)} @@\n` + body;
  }
  return out;
}

function normalDiff(a, b, ops) {
  let out = "";
  let i = 0;
  while (i < ops.length) {
    if (ops[i].t === "=") {
      i++;
      continue;
    }
    const del = [];
    const add = [];
    while (i < ops.length && ops[i].t !== "=") {
      if (ops[i].t === "-") del.push(ops[i].a);
      else add.push(ops[i].b);
      i++;
    }
    const prevA = ops.slice(0, i).filter((op) => op.a !== undefined && op.t !== "-").length;
    const prevB = ops.slice(0, i).filter((op) => op.b !== undefined && op.t !== "+").length;
    const r = (xs) => (xs.length === 1 ? `${xs[0] + 1}` : `${xs[0] + 1},${xs[xs.length - 1] + 1}`);
    if (del.length && add.length) out += `${r(del)}c${r(add)}\n`;
    else if (del.length) out += `${r(del)}d${prevB}\n`;
    else out += `${prevA}a${r(add)}\n`;
    for (const k of del) out += `< ${a[k]}\n`;
    if (del.length && add.length) out += "---\n";
    for (const k of add) out += `> ${b[k]}\n`;
  }
  return out;
}

async function diff(args, io) {
  const { o, rest } = getopt("diff", args, "uU:qsbwBiNracC:yp", {
    unified: "u",
    "unified=": "U",
    brief: "q",
    "report-identical-files": "s",
    "ignore-space-change": "b",
    "ignore-all-space": "w",
    "ignore-blank-lines": "B",
    "ignore-case": "i",
    "new-file": "N",
    text: "a",
    recursive: "r",
    "color=?": "color",
    "label=": "label",
    "show-c-function": "p",
  }, { usageCode: 2 });
  if (rest.length !== 2) throw new CmdError(rest.length < 2 ? `diff: missing operand after '${rest[0] ?? "diff"}'\ndiff: Try 'diff --help' for more information.` : `diff: extra operand '${rest[2]}'\ndiff: Try 'diff --help' for more information.`, 2);
  const [fa, fb] = rest;
  const ra = await readInput(io, fa);
  const rb = await readInput(io, fb);
  for (const [f, r] of [[fa, ra], [fb, rb]]) {
    if (r.error && !(o.N && r.error === "No such file or directory")) throw new CmdError(`diff: ${f}: ${r.error}`, 2);
  }
  const ta = ra.error ? "" : ra.text;
  const tb = rb.error ? "" : rb.text;
  const norm = (l) => {
    if (o.w) l = l.replace(/\s+/g, "");
    else if (o.b) l = l.replace(/\s+/g, " ").replace(/ $/, "");
    if (o.i) l = l.toLowerCase();
    return l;
  };
  const la = toLines(ta);
  const lb = toLines(tb);
  const na = la.map(norm);
  const nb = lb.map(norm);
  let ops = diffOps(na, nb);
  if (o.B) ops = ops.map((op) => (op.t === "-" && la[op.a].trim() === "") || (op.t === "+" && lb[op.b].trim() === "") ? { ...op, skip: true } : op).filter((op) => !op.skip);
  const same = ops.every((op) => op.t === "=");
  if (same) {
    if (o.s) io.out(`Files ${fa} and ${fb} are identical\n`);
    return 0;
  }
  if (o.q) {
    io.out(`Files ${fa} and ${fb} differ\n`);
    return 1;
  }
  if (o.u || o.U !== undefined) {
    const stamp = (r) => {
      const st = r.path ? io.sys.fs.stat(r.path) : null;
      const ms = st ? st.mtime : io.sys.now();
      const d = new Date(ms).toISOString().replace("T", " ").replace(/\.(\d+)Z$/, (_, f) => "." + f.padEnd(9, "0") + " +0000");
      return d;
    };
    io.out(`--- ${fa}\t${stamp(ra)}\n+++ ${fb}\t${stamp(rb)}\n` + unifiedHunks(la, lb, ops, o.U !== undefined ? parseInt(o.U, 10) : 3));
  } else io.out(normalDiff(la, lb, ops));
  return 1;
}

// ------------------------------------------------------------------ checksums

function digestOf(alg, r) {
  const h = createHash(alg);
  if (r.entry && r.entry.c === undefined) h.update(`bin:${r.entry.h ?? ""}:${r.entry.s ?? 0}`);
  else if (r.entry?.gz) h.update(`gz:${r.entry.h ?? ""}:${r.entry.c}`);
  else h.update(r.text, "utf8");
  return h.digest("hex");
}

function hashCmd(alg) {
  return async (args, io) => {
    const { o, rest } = getopt(io.name, args, "cbtwz", { check: "c", binary: "b", text: "t", quiet: "quiet", status: "status", warn: "w", strict: "strict" });
    let code = 0;
    if (o.c) {
      let bad = 0;
      let missing = 0;
      for (const f of rest.length ? rest : ["-"]) {
        const r = await readInput(io, f);
        if (r.error) {
          io.err(`${io.name}: ${f}: ${r.error}\n`);
          code = 1;
          continue;
        }
        for (const line of toLines(r.text)) {
          const m = /^([0-9a-fA-F]+) [ *](.+)$/.exec(line);
          if (!m) continue;
          const t = await readInput(io, m[2]);
          if (t.error) {
            io.err(`${io.name}: ${m[2]}: ${t.error}\n`);
            if (!o.status) io.out(`${m[2]}: FAILED open or read\n`);
            missing++;
            continue;
          }
          const ok = digestOf(alg, t) === m[1].toLowerCase();
          if (!ok) bad++;
          if (!o.status && !(ok && o.quiet)) io.out(`${m[2]}: ${ok ? "OK" : "FAILED"}\n`);
        }
      }
      if (missing && !o.status) io.err(`${io.name}: WARNING: ${missing} listed file${missing > 1 ? "s" : ""} could not be read\n`);
      if (bad && !o.status) io.err(`${io.name}: WARNING: ${bad} computed checksum${bad > 1 ? "s" : ""} did NOT match\n`);
      return bad || missing || code ? 1 : 0;
    }
    for (const f of rest.length ? rest : ["-"]) {
      const r = await readInput(io, f);
      if (r.error) {
        io.err(`${io.name}: ${f}: ${r.error}\n`);
        code = 1;
        continue;
      }
      io.out(`${digestOf(alg, r)}  ${f}\n`);
    }
    return code;
  };
}

async function base64(args, io) {
  const { o, rest } = getopt("base64", args, "diw:", { decode: "d", "ignore-garbage": "i", "wrap=": "w" });
  const r = await readInput(io, rest[0] ?? "-");
  if (r.error) throw new CmdError(`base64: ${rest[0]}: ${r.error}`);
  if (o.d) {
    io.out(Buffer.from(r.text.replace(/\s+/g, ""), "base64").toString("utf8"));
    return 0;
  }
  const enc = Buffer.from(r.text, "utf8").toString("base64");
  const w = o.w === undefined ? 76 : parseInt(o.w, 10);
  io.out((w > 0 ? enc.match(new RegExp(`.{1,${w}}`, "g"))?.join("\n") ?? "" : enc) + "\n");
  return 0;
}

// ------------------------------------------------------------------ grep

function grepRegex(pats, o, mode) {
  const extended = !!o.E || (mode === "E" && !o.G && !o.F);
  const fixed = !!o.F || (mode === "F" && !o.G && !o.E);
  const srcs = pats.map((p) => (o.P ? p : posixToJs(p, { extended, fixed })));
  const wrap = (s) => (o.x ? `^(?:${s})$` : o.w ? `(?<![A-Za-z0-9_])(?:${s})(?![A-Za-z0-9_])` : `(?:${s})`);
  const src = srcs.map(wrap).join("|");
  const flags = o.i && !o.noi ? "i" : "";
  const re = makeRegex(src, flags);
  const reG = makeRegex(src, flags + "g");
  if (!re) {
    const p = pats.join("\n");
    if (/\[/.test(p) && !/\]/.test(p)) throw new CmdError("grep: Unmatched [, [^, [:, [., or [=", 2);
    if (/[()]/.test(p)) throw new CmdError("grep: Unmatched ( or \\(", 2);
    throw new CmdError("grep: Invalid regular expression", 2);
  }
  return { re, reG };
}

function matchGlob(name, pat) {
  return globToRegex(pat).test(name);
}

async function grep(args, io) {
  const mode = io.name === "egrep" ? "E" : io.name === "fgrep" ? "F" : "G";
  if (io.name === "egrep" || io.name === "fgrep") io.err(`${io.name}: warning: ${io.name} is obsolescent; using grep -${mode}\n`);
  const pre = args.flatMap((a) => (/^-\d+$/.test(a) ? ["-C", a.slice(1)] : [a]));
  const { o, all, rest } = getopt(
    "grep",
    pre,
    "EFGPivwxcLlnhHoqsrRe:f:m:A:B:C:abIUzZTu",
    {
      "extended-regexp": "E",
      "fixed-strings": "F",
      "basic-regexp": "G",
      "perl-regexp": "P",
      "ignore-case": "i",
      "no-ignore-case": "noi",
      "invert-match": "v",
      "word-regexp": "w",
      "line-regexp": "x",
      count: "c",
      "files-without-match": "L",
      "files-with-matches": "l",
      "line-number": "n",
      "no-filename": "h",
      "with-filename": "H",
      "only-matching": "o",
      quiet: "q",
      silent: "q",
      "no-messages": "s",
      recursive: "r",
      "dereference-recursive": "R",
      "regexp=": "e",
      "file=": "f",
      "max-count=": "m",
      "after-context=": "A",
      "before-context=": "B",
      "context=": "C",
      text: "a",
      "byte-offset": "b",
      "color=?": "color",
      "colour=?": "color",
      "include=": "include",
      "exclude=": "exclude",
      "exclude-dir=": "excludeDir",
      "binary-files=": "binaryFiles",
      "line-buffered": "lb",
      null: "Z",
      "label=": "label",
      "null-data": "z",
      "initial-tab": "T",
    },
    { usageCode: 2 },
  );
  const pats = [];
  for (const e of all.e || []) pats.push(...String(e).split("\n"));
  for (const f of all.f || []) {
    const r = await readInput(io, f);
    if (r.error) throw new CmdError(`grep: ${f}: ${r.error}`, 2);
    pats.push(...toLines(r.text));
  }
  let operands = rest;
  if (!all.e && !all.f) {
    if (!rest.length) throw new CmdError("Usage: grep [OPTION]... PATTERNS [FILE]...\nTry 'grep --help' for more information.", 2);
    pats.push(...rest[0].split("\n"));
    operands = rest.slice(1);
  }
  const { re, reG } = grepRegex(pats, o, mode);
  const recursive = o.r || o.R;
  const implicitDot = recursive && !operands.length;
  if (!operands.length) operands = recursive ? ["."] : ["-"];
  const fs = io.sys.fs;
  let hadError = false;
  const targets = [];
  for (const op of operands) {
    if (op === "-") {
      targets.push({ arg: "-", disp: o.label ?? "(standard input)" });
      continue;
    }
    const p = io.abs(op);
    if (recursive && fs.isDir(p)) {
      const walk = (dir, disp) => {
        const err = fs.readError(dir, io.ctx);
        if (err) {
          if (!o.s) io.err(`grep: ${disp}: ${err}\n`);
          hadError = true;
          return;
        }
        for (const name of fs.children(dir)) {
          const cp = dir === "/" ? `/${name}` : `${dir}/${name}`;
          const cd = disp === "" ? name : disp.endsWith("/") ? disp + name : `${disp}/${name}`;
          if (fs.isDir(cp)) {
            if ((all.excludeDir || []).some((g) => matchGlob(name, g))) continue;
            walk(cp, cd);
          } else {
            if (all.include && !all.include.some((g) => matchGlob(name, g))) continue;
            if ((all.exclude || []).some((g) => matchGlob(name, g))) continue;
            targets.push({ arg: cp, disp: cd, abs: true });
          }
        }
      };
      walk(p, implicitDot ? "" : op);
    } else targets.push({ arg: op, disp: op });
  }
  const showName = o.H || (!o.h && (targets.length > 1 || (recursive && !(operands.length === 1 && !fs.isDir(io.abs(operands[0]))))));
  const A = +(o.A ?? o.C ?? 0);
  const B = +(o.B ?? o.C ?? 0);
  const useCtx = (A > 0 || B > 0) && !o.c && !o.l && !o.L && !o.q;
  let anyMatch = false;
  let printedGroup = false;
  for (const t of targets) {
    const r = await readInput(io, t.arg);
    if (r.error) {
      if (r.dir && !recursive) {
        if (!o.s) io.err(`grep: ${t.disp}: Is a directory\n`);
        continue;
      }
      if (!o.s) io.err(`grep: ${t.disp}: ${r.error}\n`);
      hadError = true;
      continue;
    }
    let text = r.text;
    const z = io.name === "zgrep" && r.gzText !== undefined;
    if (z) text = r.gzText;
    const binary = r.binary && !z && !o.a;
    if (binary && (o.I || o.binaryFiles === "without-match")) continue;
    const ls = toLines(text);
    let count = 0;
    const out = [];
    let lastPrinted = -1;
    let afterLeft = 0;
    const prefix = (i, sep) => (showName ? t.disp + sep : "") + (o.n ? i + 1 + sep : "");
    for (let i = 0; i < ls.length; i++) {
      const line = ls[i];
      const matched = re.test(line) !== !!o.v;
      if (matched) {
        if (o.m !== undefined && count >= +o.m) break;
        count++;
        anyMatch = true;
        if (o.q) return 0;
        if (o.l || o.L || o.c || binary) continue;
        if (useCtx) {
          const from = Math.max(lastPrinted + 1, i - B);
          if ((lastPrinted >= 0 && from > lastPrinted + 1) || (lastPrinted < 0 && printedGroup)) out.push("--");
          for (let k = from; k < i; k++) out.push(prefix(k, "-") + ls[k]);
        }
        if (o.o && !o.v) {
          reG.lastIndex = 0;
          let m;
          while ((m = reG.exec(line))) {
            if (m[0].length === 0) {
              reG.lastIndex++;
              continue;
            }
            out.push(prefix(i, ":") + m[0]);
          }
        } else out.push(prefix(i, ":") + line);
        lastPrinted = i;
        afterLeft = A;
      } else if (useCtx && afterLeft > 0) {
        out.push(prefix(i, "-") + line);
        lastPrinted = i;
        afterLeft--;
      }
    }
    if (o.c) io.out(`${showName ? t.disp + ":" : ""}${count}\n`);
    else if (o.l) {
      if (count) io.out(t.disp + "\n");
    } else if (o.L) {
      if (!count) io.out(t.disp + "\n");
    } else if (binary && count) io.err(`grep: ${t.disp}: binary file matches\n`);
    else if (out.length) {
      io.out(joinLines(out));
      if (useCtx) printedGroup = true;
    }
  }
  if (hadError) return 2;
  return anyMatch ? 0 : 1;
}

async function zcat(args, io) {
  const files = args.filter((a) => a === "-" || !a.startsWith("-"));
  const force = args.some((a) => /^-[a-z]*f/.test(a));
  let code = 0;
  for (const f of files.length ? files : ["-"]) {
    const r = await readInput(io, f);
    if (r.error) {
      io.err(`gzip: ${f}: ${r.error}\n`);
      code = 1;
      continue;
    }
    if (r.gzText !== undefined) io.out(r.gzText);
    else if (r.entry?.gz) io.out(r.text);
    else if (force) io.out(r.text);
    else {
      io.err(`gzip: ${f}: not in gzip format\n`);
      code = 1;
    }
  }
  return code;
}

async function seq(args, io) {
  let sep = "\n";
  let w = false;
  let fmt = null;
  const nums = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-s") sep = unescapeC(args[++i] ?? "").text;
    else if (a.startsWith("-s") && !/^-s\d/.test(a)) sep = unescapeC(a.slice(2)).text;
    else if (a === "-w" || a === "--equal-width") w = true;
    else if (a === "-f") fmt = args[++i];
    else if (a.startsWith("--separator=")) sep = unescapeC(a.slice(12)).text;
    else if (a.startsWith("--format=")) fmt = a.slice(9);
    else nums.push(a);
  }
  for (const n of nums) if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(n)) throw new CmdError(`seq: invalid floating point argument: '${n}'\nTry 'seq --help' for more information.`);
  if (!nums.length) throw new CmdError("seq: missing operand\nTry 'seq --help' for more information.");
  const [first, incr, last] = nums.length === 1 ? ["1", "1", nums[0]] : nums.length === 2 ? [nums[0], "1", nums[1]] : nums;
  const dec = Math.max(...[first, incr].map((s) => (s.includes(".") ? s.split(".")[1].length : 0)));
  const f = Number(first);
  const st = Number(incr);
  const l = Number(last);
  if (st === 0) throw new CmdError(`seq: invalid Zero increment value: '${incr}'\nTry 'seq --help' for more information.`);
  const out = [];
  for (let k = 0; out.length < 200000; k++) {
    const x = f + k * st;
    if (st > 0 ? x > l + 1e-9 : x < l - 1e-9) break;
    out.push(fmt ? cformat(fmt, [x], { num: Number, str: String }) : x.toFixed(dec));
  }
  if (w) {
    const width = Math.max(...out.map((s) => s.replace("-", "").length));
    for (let i = 0; i < out.length; i++) out[i] = out[i].startsWith("-") ? "-" + out[i].slice(1).padStart(width, "0") : out[i].padStart(width, "0");
  }
  if (out.length) io.out(out.join(sep) + "\n");
  return 0;
}

async function yes(args, io) {
  const s = (args.join(" ") || "y") + "\n";
  io.out(s.repeat(2000));
  return 0;
}

async function basename(args, io) {
  let multi = false;
  let suffix = null;
  const names = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-a" || args[i] === "--multiple") multi = true;
    else if (args[i] === "-s") {
      suffix = args[++i];
      multi = true;
    } else if (args[i].startsWith("--suffix=")) {
      suffix = args[i].slice(9);
      multi = true;
    } else if (args[i] === "--") names.push(...args.slice(i + 1)) && (i = args.length);
    else names.push(args[i]);
  }
  if (!names.length) throw new CmdError("basename: missing operand\nTry 'basename --help' for more information.");
  if (!multi && names.length === 2) {
    suffix = names[1];
    names.length = 1;
  } else if (!multi && names.length > 2) throw new CmdError(`basename: extra operand '${names[2]}'\nTry 'basename --help' for more information.`);
  for (const n of names) {
    let s = n.replace(/\/+$/, "");
    if (s === "" && n.startsWith("/")) {
      io.out("/\n");
      continue;
    }
    s = s.slice(s.lastIndexOf("/") + 1);
    if (suffix && s !== suffix && s.endsWith(suffix)) s = s.slice(0, -suffix.length);
    io.out(s + "\n");
  }
  return 0;
}

async function dirname(args, io) {
  const names = args.filter((a) => a !== "--");
  if (!names.length) throw new CmdError("dirname: missing operand\nTry 'dirname --help' for more information.");
  for (const n of names) {
    let s = n.replace(/\/+$/, "");
    if (s === "") {
      io.out(n.startsWith("/") ? "/\n" : ".\n");
      continue;
    }
    const i = s.lastIndexOf("/");
    if (i < 0) io.out(".\n");
    else io.out((s.slice(0, i).replace(/\/+$/, "") || "/") + "\n");
  }
  return 0;
}

export const TEXT_COMMANDS = {
  echo,
  printf,
  cat,
  less: cat,
  more: cat,
  head,
  tail,
  wc,
  sort,
  uniq,
  cut,
  tr,
  column,
  tac: (args, io) => simpleMap(args, io, (t) => joinLines(toLines(t).reverse())),
  rev: (args, io) => simpleMap(args, io, (t) => joinLines(toLines(t).map((l) => [...l].reverse().join("")))),
  nl,
  tee,
  diff,
  md5sum: hashCmd("md5"),
  sha1sum: hashCmd("sha1"),
  sha256sum: hashCmd("sha256"),
  base64,
  grep,
  egrep: grep,
  fgrep: grep,
  zgrep: grep,
  zcat,
  zless: zcat,
  zmore: zcat,
  seq,
  yes,
  basename,
  dirname,
};

export { baseOf };
