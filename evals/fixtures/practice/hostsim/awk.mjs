// A compact POSIX awk with the common gawk extensions, for the host simulator.
import { posixToJs, makeRegex, unescapeC, cformat, fmtG, strftime } from "./text.mjs";

class AwkError extends Error {
  constructor(msg, code = 2) {
    super(msg);
    this.userMessage = `awk: ${msg}\n`;
    this.code = code;
  }
}

const UNINIT = Object.freeze({ uninit: true });
class StrNum {
  constructor(s) {
    this.s = s;
  }
}
const NUMERIC = /^\s*[-+]?(?:\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)\s*$/;
const NUM_PREFIX = /^\s*[-+]?(?:\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)/;

function strtod(s) {
  const m = NUM_PREFIX.exec(s);
  if (m) return Number(m[0]);
  const h = /^\s*([-+]?)(inf|infinity|nan)\b/i.exec(s);
  if (h && h[1]) return h[2].toLowerCase() === "nan" ? NaN : h[1] === "-" ? -Infinity : Infinity;
  return 0;
}

function toNum(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string") return strtod(v);
  if (v instanceof StrNum) return strtod(v.s);
  return 0;
}

function numLike(v) {
  return typeof v === "number" || v === UNINIT || (v instanceof StrNum && NUMERIC.test(v.s));
}

function truthy(v) {
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v !== "";
  if (v instanceof StrNum) return NUMERIC.test(v.s) ? strtod(v.s) !== 0 : v.s !== "";
  return false;
}

function numStr(n, fmt) {
  if (Number.isInteger(n)) return Number.isSafeInteger(n) ? String(n) : BigInt(n).toString();
  if (Number.isNaN(n)) return n < 0 ? "-nan" : "nan";
  if (!Number.isFinite(n)) return n < 0 ? "-inf" : "inf";
  if (fmt === "%.6g") return fmtG(n, 6);
  return cformat(fmt, [n], { num: (x) => x, str: String });
}

// ---------------------------------------------------------------- lexer

const KEYWORDS = new Set(["BEGIN", "END", "function", "func", "if", "else", "while", "for", "do", "break", "continue", "next", "nextfile", "exit", "return", "delete", "in", "getline", "print", "printf"]);
const BUILTIN_FUNCS = new Set(["length", "substr", "index", "split", "sub", "gsub", "gensub", "match", "sprintf", "tolower", "toupper", "int", "sqrt", "exp", "log", "sin", "cos", "atan2", "rand", "srand", "system", "close", "fflush", "strftime", "systime", "asort", "asorti"]);
const OPS = ["**=", "+=", "-=", "*=", "/=", "%=", "^=", "**", "==", "<=", ">=", "!=", "++", "--", "&&", "||", ">>", "!~", "+", "-", "*", "/", "%", "^", "!", "<", ">", "|", "?", ":", "~", "$", "=", "(", ")", "[", "]", "{", "}", ";", ","];
const STR_ESC = { n: "\n", t: "\t", r: "\r", "\\": "\\", '"': '"', "/": "/", a: "\x07", b: "\b", f: "\f", v: "\v" };

function lex(src) {
  const toks = [];
  let i = 0;
  let line = 1;
  const push = (type, value) => toks.push({ type, value, line });
  const divOk = () => {
    const t = toks[toks.length - 1];
    if (!t) return false;
    if (["num", "str", "name"].includes(t.type)) return true;
    if (t.type === "builtin" && t.value === "length") return true;
    return t.type === "op" && [")", "]", "$", "++", "--"].includes(t.value);
  };
  while (i < src.length) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "\\" && (src[i + 1] === "\n" || (src[i + 1] === "\r" && src[i + 2] === "\n"))) {
      i += src[i + 1] === "\n" ? 2 : 3;
      line++;
      continue;
    }
    if (c === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "\n") {
      if (toks.length && toks[toks.length - 1].type !== "nl") push("nl");
      line++;
      i++;
      continue;
    }
    if (c === '"') {
      let s = "";
      i++;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\n") throw new AwkError(`cmd. line:${line}: unterminated string`);
        if (src[i] === "\\" && i + 1 < src.length) {
          const n = src[i + 1];
          if (n in STR_ESC) {
            s += STR_ESC[n];
            i += 2;
          } else if (/[0-7]/.test(n)) {
            const m = /^[0-7]{1,3}/.exec(src.slice(i + 1));
            s += String.fromCharCode(parseInt(m[0], 8));
            i += 1 + m[0].length;
          } else if (n === "\n") {
            i += 2;
            line++;
          } else {
            s += n;
            i += 2;
          }
          continue;
        }
        s += src[i++];
      }
      if (i >= src.length) throw new AwkError(`cmd. line:${line}: unterminated string`);
      i++;
      push("str", s);
      continue;
    }
    if (c === "/" && !divOk()) {
      let s = "";
      let inBr = false;
      i++;
      while (i < src.length && (inBr || src[i] !== "/")) {
        if (src[i] === "\n") throw new AwkError(`cmd. line:${line}: unterminated regexp`);
        if (src[i] === "\\" && i + 1 < src.length) {
          s += src[i + 1] === "/" ? "/" : src[i] + src[i + 1];
          i += 2;
          continue;
        }
        if (src[i] === "[" && !inBr) {
          inBr = true;
          s += src[i++];
          if (src[i] === "^") s += src[i++];
          if (src[i] === "]") s += src[i++];
          continue;
        }
        if (src[i] === "[" && inBr && src[i + 1] === ":") {
          const end = src.indexOf(":]", i + 2);
          if (end > 0) {
            s += src.slice(i, end + 2);
            i = end + 2;
            continue;
          }
        }
        if (src[i] === "]" && inBr) inBr = false;
        s += src[i++];
      }
      if (i >= src.length) throw new AwkError(`cmd. line:${line}: unterminated regexp`);
      i++;
      push("ere", s);
      continue;
    }
    const num = /^(?:0[xX][0-9a-fA-F]+|\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?)/.exec(src.slice(i));
    if (num) {
      push("num", Number(num[0]));
      i += num[0].length;
      continue;
    }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i));
    if (id) {
      const w = id[0];
      i += w.length;
      if (KEYWORDS.has(w)) push("kw", w === "func" ? "function" : w);
      else if (BUILTIN_FUNCS.has(w)) push("builtin", w);
      else if (src[i] === "(") push("funcname", w);
      else push("name", w);
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new AwkError(`cmd. line:${line}: invalid char '${c}' in expression`);
    push("op", op === "**" ? "^" : op === "**=" ? "^=" : op);
    i += op.length;
  }
  push("eof");
  return toks;
}

// ---------------------------------------------------------------- parser

const ASSIGN_OPS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "^="]);
const isLvalue = (e) => e.type === "var" || e.type === "index" || e.type === "field";

class Parser {
  constructor(toks) {
    this.t = toks;
    this.p = 0;
  }
  peek(k = 0) {
    return this.t[this.p + k];
  }
  next() {
    return this.t[this.p++];
  }
  isOp(v, k = 0) {
    const t = this.peek(k);
    return t.type === "op" && t.value === v;
  }
  isKw(v, k = 0) {
    const t = this.peek(k);
    return t.type === "kw" && t.value === v;
  }
  fail(t = this.peek()) {
    const near = t.type === "eof" ? "end of program" : t.type === "nl" ? "newline" : `'${t.value}'`;
    throw new AwkError(`cmd. line:${t.line}: syntax error near ${near}`);
  }
  expectOp(v) {
    if (!this.isOp(v)) this.fail();
    return this.next();
  }
  skipNl() {
    while (this.peek().type === "nl") this.p++;
  }
  skipTerms() {
    while (this.peek().type === "nl" || this.isOp(";")) this.p++;
  }
  isTerm(k = 0) {
    const t = this.peek(k);
    return t.type === "nl" || t.type === "eof" || (t.type === "op" && (t.value === ";" || t.value === "}"));
  }

  program() {
    const prog = { begin: [], end: [], rules: [], funcs: Object.create(null) };
    this.skipTerms();
    while (this.peek().type !== "eof") {
      if (this.isKw("BEGIN")) {
        this.next();
        this.skipNl();
        prog.begin.push(this.block());
      } else if (this.isKw("END")) {
        this.next();
        this.skipNl();
        prog.end.push(this.block());
      } else if (this.isKw("function")) {
        this.next();
        const nt = this.next();
        if (nt.type !== "funcname" && nt.type !== "name") this.fail(nt);
        this.expectOp("(");
        const params = [];
        while (!this.isOp(")")) {
          const pt = this.next();
          if (pt.type !== "name") this.fail(pt);
          params.push(pt.value);
          if (this.isOp(",")) {
            this.next();
            this.skipNl();
          }
        }
        this.next();
        this.skipNl();
        prog.funcs[nt.value] = { params, body: this.block() };
      } else {
        let pattern = null;
        let pattern2 = null;
        if (!this.isOp("{")) {
          pattern = this.expr();
          if (this.isOp(",")) {
            this.next();
            this.skipNl();
            pattern2 = this.expr();
          }
        }
        const action = this.isOp("{") ? this.block() : null;
        prog.rules.push({ pattern, pattern2, action, inRange: false });
        if (!action && !this.isTerm() && this.peek().type !== "eof") this.fail();
      }
      this.skipTerms();
    }
    return prog;
  }

  block() {
    this.expectOp("{");
    const body = [];
    this.skipTerms();
    while (!this.isOp("}")) {
      if (this.peek().type === "eof") this.fail();
      body.push(this.stmt());
      this.skipTerms();
    }
    this.next();
    return { type: "block", body };
  }

  endSimple() {
    if (!this.isTerm()) this.fail();
  }

  body() {
    if (this.isOp(";")) {
      this.next();
      return { type: "block", body: [] };
    }
    this.skipNl();
    return this.stmt();
  }

  stmt() {
    if (this.isOp("{")) return this.block();
    if (this.isKw("if")) {
      this.next();
      this.expectOp("(");
      const cond = this.expr();
      this.expectOp(")");
      const then = this.body();
      const save = this.p;
      this.skipTerms();
      if (this.isKw("else")) {
        this.next();
        this.skipNl();
        return { type: "if", cond, then, else: this.stmt() };
      }
      this.p = save;
      return { type: "if", cond, then, else: null };
    }
    if (this.isKw("while")) {
      this.next();
      this.expectOp("(");
      const cond = this.expr();
      this.expectOp(")");
      return { type: "while", cond, body: this.body() };
    }
    if (this.isKw("do")) {
      this.next();
      this.skipNl();
      const body = this.stmt();
      this.skipTerms();
      if (!this.isKw("while")) this.fail();
      this.next();
      this.expectOp("(");
      const cond = this.expr();
      this.expectOp(")");
      this.endSimple();
      return { type: "do", cond, body };
    }
    if (this.isKw("for")) {
      this.next();
      this.expectOp("(");
      if (this.peek().type === "name" && this.isKw("in", 1) && this.peek(2).type === "name" && this.isOp(")", 3)) {
        const v = this.next().value;
        this.next();
        const arr = this.next().value;
        this.next();
        return { type: "forin", v, arr, body: this.body() };
      }
      const init = this.isOp(";") ? null : this.simple();
      this.expectOp(";");
      this.skipNl();
      const cond = this.isOp(";") ? null : this.expr();
      this.expectOp(";");
      this.skipNl();
      const step = this.isOp(")") ? null : this.simple();
      this.expectOp(")");
      return { type: "for", init, cond, step, body: this.body() };
    }
    if (this.isOp(";")) {
      this.next();
      return { type: "block", body: [] };
    }
    const s = this.simple();
    this.endSimple();
    return s;
  }

  simple() {
    const t = this.peek();
    if (t.type === "kw") {
      switch (t.value) {
        case "print":
        case "printf":
          return this.print();
        case "delete": {
          this.next();
          const nt = this.next();
          if (nt.type !== "name") this.fail(nt);
          if (this.isOp("[")) {
            this.next();
            const subs = this.exprList();
            this.expectOp("]");
            return { type: "delete", name: nt.value, subs };
          }
          return { type: "delete", name: nt.value, subs: null };
        }
        case "next":
        case "nextfile":
        case "break":
        case "continue":
          this.next();
          return { type: t.value };
        case "exit":
        case "return": {
          this.next();
          const e = this.isTerm() ? null : this.expr();
          return { type: t.value, e };
        }
        default:
          break;
      }
    }
    return { type: "expr", e: this.expr() };
  }

  print() {
    const kind = this.next().value;
    let args = [];
    if (!this.isTerm() && !this.isOp(">") && !this.isOp(">>") && !this.isOp("|")) {
      args = this.exprList({ noGt: true });
      if (args.length === 1 && args[0].type === "group") args = args[0].list;
    }
    let redir = null;
    if (this.isOp(">") || this.isOp(">>") || this.isOp("|")) {
      const op = this.next().value;
      redir = { op, target: this.concat({ noGt: true }) };
    }
    if (kind === "printf" && !args.length) this.fail();
    return { type: kind, args, redir };
  }

  exprList(f = {}) {
    const list = [this.expr(f)];
    while (this.isOp(",")) {
      this.next();
      this.skipNl();
      list.push(this.expr(f));
    }
    return list;
  }

  expr(f = {}) {
    const left = this.ternary(f);
    const t = this.peek();
    if (t.type === "op" && ASSIGN_OPS.has(t.value) && isLvalue(left)) {
      this.next();
      this.skipNl();
      return { type: "assign", op: t.value, left, right: this.expr(f) };
    }
    return left;
  }

  ternary(f) {
    const cond = this.or(f);
    if (!this.isOp("?")) return cond;
    this.next();
    this.skipNl();
    const a = this.expr(f);
    this.skipNl();
    this.expectOp(":");
    this.skipNl();
    const b = this.expr(f);
    return { type: "cond", cond, a, b };
  }

  or(f) {
    let left = this.and(f);
    while (this.isOp("||")) {
      this.next();
      this.skipNl();
      left = { type: "or", a: left, b: this.and(f) };
    }
    return left;
  }

  and(f) {
    let left = this.inExpr(f);
    while (this.isOp("&&")) {
      this.next();
      this.skipNl();
      left = { type: "and", a: left, b: this.inExpr(f) };
    }
    return left;
  }

  inExpr(f) {
    let left = this.match(f);
    while (this.isKw("in")) {
      this.next();
      const nt = this.next();
      if (nt.type !== "name") this.fail(nt);
      left = { type: "in", subs: left.type === "group" ? left.list : [left], name: nt.value };
    }
    return left;
  }

  match(f) {
    let left = this.compare(f);
    while (this.isOp("~") || this.isOp("!~")) {
      const neg = this.next().value === "!~";
      left = { type: "match", neg, a: left, re: this.compare(f) };
    }
    return left;
  }

  compare(f) {
    let left = this.concat(f);
    for (;;) {
      if (this.isOp("|") && this.isKw("getline", 1)) {
        this.next();
        this.next();
        const v = this.optLvalue();
        left = { type: "getline", src: "cmd", cmd: left, v };
        continue;
      }
      break;
    }
    const t = this.peek();
    if (t.type === "op" && ["<", "<=", "==", "!=", ">=", ">"].includes(t.value) && !(f.noGt && t.value === ">")) {
      this.next();
      return { type: "cmp", op: t.value, a: left, b: this.concat(f) };
    }
    return left;
  }

  canConcat() {
    const t = this.peek();
    if (["num", "str", "ere", "name", "funcname", "builtin"].includes(t.type)) return true;
    return t.type === "op" && (t.value === "$" || t.value === "(");
  }

  concat(f) {
    let left = this.additive(f);
    while (this.canConcat()) left = { type: "concat", a: left, b: this.additive(f) };
    return left;
  }

  additive(f) {
    let left = this.mul(f);
    while (this.isOp("+") || this.isOp("-")) {
      const op = this.next().value;
      left = { type: "bin", op, a: left, b: this.mul(f) };
    }
    return left;
  }

  mul(f) {
    let left = this.unary(f);
    while (this.isOp("*") || this.isOp("/") || this.isOp("%")) {
      const op = this.next().value;
      left = { type: "bin", op, a: left, b: this.unary(f) };
    }
    return left;
  }

  unary(f) {
    if (this.isOp("!")) {
      this.next();
      return { type: "not", e: this.unary(f) };
    }
    if (this.isOp("-")) {
      this.next();
      return { type: "neg", e: this.unary(f) };
    }
    if (this.isOp("+")) {
      this.next();
      return { type: "pos", e: this.unary(f) };
    }
    return this.pow(f);
  }

  pow(f) {
    const base = this.postfix(f);
    if (!this.isOp("^")) return base;
    this.next();
    let exp;
    if (this.isOp("-")) {
      this.next();
      exp = { type: "neg", e: this.pow(f) };
    } else if (this.isOp("+")) {
      this.next();
      exp = this.pow(f);
    } else if (this.isOp("!")) {
      this.next();
      exp = { type: "not", e: this.pow(f) };
    } else exp = this.pow(f);
    return { type: "bin", op: "^", a: base, b: exp };
  }

  postfix(f) {
    const e = this.primary(f);
    if (isLvalue(e) && (this.isOp("++") || this.isOp("--"))) {
      return { type: "incdec", post: true, delta: this.next().value === "++" ? 1 : -1, e };
    }
    return e;
  }

  optLvalue() {
    const t = this.peek();
    if (t.type === "name") return this.primary({});
    if (t.type === "op" && t.value === "$") return this.primary({});
    return null;
  }

  primary(f) {
    const t = this.next();
    switch (t.type) {
      case "num":
        return { type: "num", v: t.value };
      case "str":
        return { type: "str", v: t.value };
      case "ere":
        return { type: "regex", src: t.value };
      case "name":
        if (this.isOp("[")) {
          this.next();
          const subs = this.exprList();
          this.expectOp("]");
          return { type: "index", name: t.value, subs };
        }
        return { type: "var", name: t.value };
      case "funcname": {
        this.expectOp("(");
        this.skipNl();
        const args = this.isOp(")") ? [] : this.exprList();
        this.skipNl();
        this.expectOp(")");
        return { type: "call", name: t.value, args };
      }
      case "builtin": {
        if (!this.isOp("(")) {
          if (t.value === "length") return { type: "builtin", name: "length", args: [] };
          this.fail(t);
        }
        this.next();
        this.skipNl();
        const args = this.isOp(")") ? [] : this.exprList();
        this.skipNl();
        this.expectOp(")");
        return { type: "builtin", name: t.value, args };
      }
      case "kw":
        if (t.value === "getline") {
          const v = this.optLvalue();
          if (this.isOp("<")) {
            this.next();
            return { type: "getline", src: "file", file: this.primaryNoConcat(), v };
          }
          return { type: "getline", src: "main", v };
        }
        this.fail(t);
        break;
      case "op":
        if (t.value === "$") {
          if (this.isOp("++") || this.isOp("--")) {
            const delta = this.next().value === "++" ? 1 : -1;
            return { type: "field", e: { type: "incdec", post: false, delta, e: this.primary(f) } };
          }
          if (this.isOp("-")) {
            this.next();
            return { type: "field", e: { type: "neg", e: this.primary(f) } };
          }
          return { type: "field", e: this.primary(f) };
        }
        if (t.value === "(") {
          this.skipNl();
          const list = this.exprList();
          this.skipNl();
          this.expectOp(")");
          if (list.length > 1) return { type: "group", list };
          return { type: "paren", e: list[0] };
        }
        if (t.value === "++" || t.value === "--") {
          const e = this.primary(f);
          if (!isLvalue(e)) this.fail(t);
          return { type: "incdec", post: false, delta: t.value === "++" ? 1 : -1, e };
        }
        if (t.value === "-") return { type: "neg", e: this.unary(f) };
        if (t.value === "+") return { type: "pos", e: this.unary(f) };
        if (t.value === "!") return { type: "not", e: this.unary(f) };
        this.fail(t);
        break;
      default:
        this.fail(t);
    }
    return null;
  }

  primaryNoConcat() {
    return this.postfix({ noGt: true });
  }
}

// ---------------------------------------------------------------- control flow

class NextSignal {}
class NextFileSignal {}
class ExitSig {
  constructor(code) {
    this.code = code;
  }
}
class ReturnSig {
  constructor(v) {
    this.v = v;
  }
}
class BreakSig {}
class ContinueSig {}

// ---------------------------------------------------------------- interpreter

class Awk {
  constructor(prog, io, { assigns, operands }) {
    this.prog = prog;
    this.io = io;
    this.g = new Map();
    this.frames = [];
    this.fields = null;
    this.rec = "";
    this.nf = 0;
    this.reCache = new Map();
    this.outFiles = new Map();
    this.pipes = new Map();
    this.readers = new Map();
    this.steps = 0;
    this.rand = 0;
    this.seed = 0;
    this.exitCode = 0;
    const set = (k, v) => this.g.set(k, v);
    set("FS", " ");
    set("OFS", " ");
    set("ORS", "\n");
    set("RS", "\n");
    set("NR", 0);
    set("FNR", 0);
    set("SUBSEP", "\x1c");
    set("CONVFMT", "%.6g");
    set("OFMT", "%.6g");
    set("RSTART", 0);
    set("RLENGTH", -1);
    set("FILENAME", "");
    const env = new Map();
    for (const [k, v] of Object.entries(io.env || {})) env.set(k, new StrNum(String(v)));
    set("ENVIRON", env);
    const argv = new Map();
    argv.set("0", "awk");
    operands.forEach((o, k) => argv.set(String(k + 1), new StrNum(o)));
    set("ARGV", argv);
    set("ARGC", operands.length + 1);
    for (const a of assigns) this.assignArg(a);
  }

  assignArg(a) {
    const eq = a.indexOf("=");
    this.setVar(a.slice(0, eq), new StrNum(unescapeC(a.slice(eq + 1)).text));
  }

  tick() {
    if (++this.steps > 3000000) throw new AwkError("program ran too long and was stopped", 124);
  }

  // ---------------- variables

  scope(name) {
    const fr = this.frames[this.frames.length - 1];
    if (fr && fr.has(name)) return fr;
    return this.g;
  }

  getVar(name) {
    if (name === "NF") return this.getNF();
    const v = this.scope(name).get(name);
    if (v instanceof LazyArr) {
      if (!v.used) return UNINIT;
      throw new AwkError(`fatal: attempt to use array \`${name}' in a scalar context`);
    }
    if (v instanceof Map) throw new AwkError(`fatal: attempt to use array \`${name}' in a scalar context`);
    return v === undefined ? UNINIT : v;
  }

  setVar(name, v) {
    if (name === "NF") {
      this.setNF(toNum(v));
      return;
    }
    const sc = this.scope(name);
    const cur = sc.get(name);
    if (cur instanceof LazyArr && !cur.used) {
      sc.set(name, v);
      return;
    }
    if (cur instanceof Map || cur instanceof LazyArr) throw new AwkError(`fatal: attempt to use array \`${name}' in a scalar context`);
    sc.set(name, v);
  }

  getArr(name) {
    const sc = this.scope(name);
    let v = sc.get(name);
    if (v instanceof LazyArr) {
      v.used = true;
      return v.m;
    }
    if (v === undefined || v === UNINIT) {
      v = new Map();
      sc.set(name, v);
    }
    if (!(v instanceof Map)) throw new AwkError(`fatal: attempt to use scalar \`${name}' as an array`);
    return v;
  }

  str(v) {
    if (typeof v === "string") return v;
    if (v instanceof StrNum) return v.s;
    if (typeof v === "number") return numStr(v, this.str(this.g.get("CONVFMT")));
    return "";
  }

  outStr(v) {
    if (typeof v === "number") return numStr(v, this.str(this.g.get("OFMT")));
    return this.str(v);
  }

  async subKey(subs) {
    const parts = [];
    for (const s of subs) parts.push(this.str(await this.eval(s)));
    return parts.join(this.str(this.g.get("SUBSEP")));
  }

  // ---------------- records and fields

  setRecord(text) {
    this.rec = text;
    this.fields = null;
  }

  split() {
    if (this.fields) return;
    this.fields = this.splitText(this.rec, this.g.get("FS")).map((s) => new StrNum(s));
    this.nf = this.fields.length;
  }

  splitText(text, fsv) {
    if (fsv && fsv.regexNode) return text === "" ? [] : reSplit(text, this.regex(fsv.src, "g"));
    const fs = this.str(fsv);
    const para = this.str(this.g.get("RS")) === "";
    if (fs === " ") {
      const t = text.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
      return t === "" ? [] : t.split(/[ \t\n]+/);
    }
    if (text === "") return [];
    if (fs === "") return [...text];
    let src = fs.length === 1 && fs !== "\\" ? posixToJs(fs, { fixed: true }) : posixToJs(fs, { extended: true });
    if (para) src = `(?:${src})|\\n`;
    return reSplit(text, this.jsre(src, "g"));
  }

  jsre(src, flags = "") {
    const key = "js\0" + flags + "\0" + src;
    let re = this.reCache.get(key);
    if (!re) {
      re = makeRegex(src, flags);
      if (!re) throw new AwkError(`fatal: invalid regexp: /${src}/`);
      this.reCache.set(key, re);
    }
    return re;
  }

  getField(i) {
    if (i < 0) throw new AwkError(`fatal: attempt to access field ${i}`);
    if (i === 0) return new StrNum(this.rec);
    this.split();
    return i <= this.fields.length ? this.fields[i - 1] : UNINIT;
  }

  setField(i, v) {
    if (i < 0) throw new AwkError(`fatal: attempt to access field ${i}`);
    if (i === 0) {
      this.setRecord(this.str(v));
      return;
    }
    this.split();
    while (this.fields.length < i) this.fields.push(new StrNum(""));
    this.fields[i - 1] = v;
    this.nf = this.fields.length;
    this.rebuild();
  }

  getNF() {
    this.split();
    return this.nf;
  }

  setNF(n) {
    this.split();
    n = Math.max(0, Math.trunc(n));
    while (this.fields.length < n) this.fields.push(new StrNum(""));
    this.fields.length = n;
    this.nf = n;
    this.rebuild();
  }

  rebuild() {
    const ofs = this.str(this.g.get("OFS"));
    this.rec = this.fields.map((f) => this.str(f)).join(ofs);
  }

  // ---------------- regex

  regex(src, flags = "") {
    const key = flags + "\0" + src;
    let re = this.reCache.get(key);
    if (!re) {
      re = makeRegex(posixToJs(src, { extended: true }), flags);
      if (!re) throw new AwkError(`fatal: invalid regexp: /${src}/`);
      this.reCache.set(key, re);
    }
    return re;
  }

  async reOf(node, flags = "") {
    if (node.type === "regex") return this.regex(node.src, flags);
    return this.regex(this.str(await this.eval(node)), flags);
  }

  // ---------------- lvalues

  async assignTo(lv, v) {
    if (lv.type === "var") this.setVar(lv.name, v);
    else if (lv.type === "index") this.getArr(lv.name).set(await this.subKey(lv.subs), v);
    else if (lv.type === "field") this.setField(Math.trunc(toNum(await this.eval(lv.e))), v);
    return v;
  }

  // ---------------- expressions

  async eval(e) {
    this.tick();
    switch (e.type) {
      case "num":
        return e.v;
      case "str":
        return e.v;
      case "regex":
        return this.regex(e.src).test(this.rec) ? 1 : 0;
      case "paren":
        return this.eval(e.e);
      case "group":
        throw new AwkError("syntax error: unexpected grouped list");
      case "var":
        return this.getVar(e.name);
      case "index": {
        const arr = this.getArr(e.name);
        const key = await this.subKey(e.subs);
        if (!arr.has(key)) arr.set(key, UNINIT);
        return arr.get(key);
      }
      case "field":
        return this.getField(Math.trunc(toNum(await this.eval(e.e))));
      case "assign": {
        if (e.op === "=") return this.assignTo(e.left, await this.eval(e.right));
        const cur = toNum(await this.eval(e.left));
        const r = toNum(await this.eval(e.right));
        return this.assignTo(e.left, arith(e.op[0], cur, r));
      }
      case "cond":
        return truthy(await this.eval(e.cond)) ? this.eval(e.a) : this.eval(e.b);
      case "or":
        return truthy(await this.eval(e.a)) || truthy(await this.eval(e.b)) ? 1 : 0;
      case "and":
        return truthy(await this.eval(e.a)) && truthy(await this.eval(e.b)) ? 1 : 0;
      case "in": {
        const arr = this.getArr(e.name);
        return arr.has(await this.subKey(e.subs)) ? 1 : 0;
      }
      case "match": {
        const s = this.str(await this.eval(e.a));
        const re = await this.reOf(e.re);
        return re.test(s) !== e.neg ? 1 : 0;
      }
      case "cmp": {
        const a = await this.eval(e.a);
        const b = await this.eval(e.b);
        let c;
        if (numLike(a) && numLike(b)) {
          const x = toNum(a);
          const y = toNum(b);
          c = x < y ? -1 : x > y ? 1 : x === y ? 0 : NaN;
        } else {
          const x = this.str(a);
          const y = this.str(b);
          c = x < y ? -1 : x > y ? 1 : 0;
        }
        switch (e.op) {
          case "<":
            return c < 0 ? 1 : 0;
          case "<=":
            return c <= 0 ? 1 : 0;
          case "==":
            return c === 0 ? 1 : 0;
          case "!=":
            return c !== 0 ? 1 : 0;
          case ">=":
            return c >= 0 ? 1 : 0;
          default:
            return c > 0 ? 1 : 0;
        }
      }
      case "concat":
        return this.str(await this.eval(e.a)) + this.str(await this.eval(e.b));
      case "bin": {
        const a = toNum(await this.eval(e.a));
        const b = toNum(await this.eval(e.b));
        return arith(e.op, a, b);
      }
      case "not":
        return truthy(await this.eval(e.e)) ? 0 : 1;
      case "neg":
        return -toNum(await this.eval(e.e));
      case "pos":
        return toNum(await this.eval(e.e));
      case "incdec": {
        const cur = toNum(await this.eval(e.e));
        await this.assignTo(e.e, cur + e.delta);
        return e.post ? cur : cur + e.delta;
      }
      case "builtin":
        return this.builtin(e);
      case "call":
        return this.call(e);
      case "getline":
        return this.getline(e);
      default:
        throw new AwkError(`internal: unknown node ${e.type}`);
    }
  }

  async call(e) {
    const fn = this.prog.funcs[e.name];
    if (!fn) throw new AwkError(`fatal: function \`${e.name}' not defined`);
    if (e.args.length > fn.params.length) throw new AwkError(`fatal: function \`${e.name}' called with more arguments than declared`);
    if (this.frames.length > 400) throw new AwkError("fatal: function call nesting too deep");
    const frame = new Map();
    const lazy = [];
    for (let k = 0; k < fn.params.length; k++) {
      const a = e.args[k];
      if (!a) {
        frame.set(fn.params[k], UNINIT);
        continue;
      }
      if (a.type === "var" && a.name !== "NF") {
        const sc = this.scope(a.name);
        const cur = sc.get(a.name);
        if (cur instanceof Map || cur instanceof LazyArr) {
          frame.set(fn.params[k], cur);
          continue;
        }
        if (cur === undefined || cur === UNINIT) {
          const lz = new LazyArr(new Map());
          frame.set(fn.params[k], lz);
          lazy.push([sc, a.name, lz]);
          continue;
        }
      }
      frame.set(fn.params[k], await this.eval(a));
    }
    this.frames.push(frame);
    let ret = UNINIT;
    try {
      await this.exec(fn.body);
    } catch (sig) {
      if (sig instanceof ReturnSig) ret = sig.v;
      else throw sig;
    } finally {
      this.frames.pop();
    }
    for (const [sc, name, lz] of lazy) if (lz.used) sc.set(name, lz.m);
    return ret;
  }

  // ---------------- builtins

  async builtin(e) {
    const a = e.args;
    const ev = async (k) => (a[k] ? this.eval(a[k]) : UNINIT);
    const s = async (k) => this.str(await ev(k));
    const n = async (k) => toNum(await ev(k));
    switch (e.name) {
      case "length": {
        if (!a.length) return [...this.rec].length;
        if (a[0].type === "var") {
          const v = this.scope(a[0].name).get(a[0].name);
          if (v instanceof Map) return v.size;
          if (v instanceof LazyArr) return v.used ? v.m.size : 0;
        }
        return [...(await s(0))].length;
      }
      case "substr": {
        const str = await s(0);
        const chars = [...str];
        let start = Math.round(await n(1));
        let end = a.length > 2 ? start + Math.round(await n(2)) : Infinity;
        if (Number.isNaN(start)) start = 1;
        start = Math.max(start, 1);
        end = Math.min(end, chars.length + 1);
        return end <= start ? "" : chars.slice(start - 1, end - 1).join("");
      }
      case "index": {
        const str = await s(0);
        const t = await s(1);
        return str.indexOf(t) + 1;
      }
      case "split": {
        const str = await s(0);
        const arr = this.arrArg(a[1]);
        arr.clear();
        let parts;
        if (a.length > 2) parts = a[2].type === "regex" ? this.splitText(str, { regexNode: true, src: a[2].src }) : this.splitText(str, await ev(2));
        else parts = this.splitText(str, this.g.get("FS"));
        parts.forEach((p, k) => arr.set(String(k + 1), new StrNum(p)));
        if (a.length > 3) {
          const seps = this.arrArg(a[3]);
          seps.clear();
        }
        return parts.length;
      }
      case "sub":
      case "gsub": {
        const re = await this.reOf(a[0], e.name === "gsub" ? "g" : "");
        const repl = await s(1);
        const target = a[2] ?? { type: "field", e: { type: "num", v: 0 } };
        if (a[2] && !isLvalue(a[2])) throw new AwkError(`fatal: ${e.name} third parameter is not a changeable object`);
        const cur = this.str(await this.eval(target));
        let count = 0;
        re.lastIndex = 0;
        const out = cur.replace(re, (m) => {
          count++;
          return expandRepl(repl, m);
        });
        if (count) await this.assignTo(target, out);
        return count;
      }
      case "gensub": {
        const how = await s(2);
        const global = /^[gG]/.test(how);
        const nth = global ? 0 : Math.max(1, Math.trunc(toNum(how)) || 1);
        const re = await this.reOf(a[0], "g");
        const repl = await s(1);
        const target = a.length > 3 ? await s(3) : this.rec;
        let k = 0;
        re.lastIndex = 0;
        return target.replace(re, (...m) => {
          k++;
          if (!global && k !== nth) return m[0];
          const groups = m.slice(0, -2).filter((x) => typeof x === "string" || x === undefined);
          return repl.replace(/\\(\d)|\\\\|\\&|&/g, (t, d) => (d !== undefined ? groups[Number(d)] ?? "" : t === "\\\\" ? "\\" : t === "\\&" ? "&" : m[0]));
        });
      }
      case "match": {
        const str = await s(0);
        const re = await this.reOf(a[1]);
        const m = re.exec(str);
        const start = m ? [...str.slice(0, m.index)].length + 1 : 0;
        this.g.set("RSTART", start);
        this.g.set("RLENGTH", m ? [...m[0]].length : -1);
        if (a.length > 2) {
          const arr = this.arrArg(a[2]);
          arr.clear();
          if (m) m.forEach((g, k) => g !== undefined && arr.set(String(k), new StrNum(g)));
        }
        return start;
      }
      case "sprintf": {
        if (!a.length) throw new AwkError("fatal: sprintf: no arguments");
        const vals = [];
        for (let k = 1; k < a.length; k++) vals.push(await this.eval(a[k]));
        return this.format(await s(0), vals);
      }
      case "tolower":
        return (await s(0)).toLowerCase();
      case "toupper":
        return (await s(0)).toUpperCase();
      case "int":
        return Math.trunc(await n(0));
      case "sqrt":
        return Math.sqrt(await n(0));
      case "exp":
        return Math.exp(await n(0));
      case "log":
        return Math.log(await n(0));
      case "sin":
        return Math.sin(await n(0));
      case "cos":
        return Math.cos(await n(0));
      case "atan2":
        return Math.atan2(await n(0), await n(1));
      case "rand":
        this.rand = (this.rand * 1103515245 + 12345 + this.seed) % 2147483648;
        return this.rand / 2147483648;
      case "srand": {
        const prev = this.seed;
        this.seed = a.length ? Math.trunc(await n(0)) : Math.floor(this.io.sys.now() / 1000);
        this.rand = this.seed;
        return prev;
      }
      case "systime":
        return Math.floor(this.io.sys.now() / 1000);
      case "strftime": {
        const fmt = a.length ? await s(0) : "%a %b %e %H:%M:%S %Z %Y";
        const ts = a.length > 1 ? await n(1) : this.io.sys.now() / 1000;
        return strftime(fmt, Math.trunc(ts) * 1000);
      }
      case "system": {
        await this.flushAll();
        const cmd = await s(0);
        const code = await this.io.runScript(cmd);
        return code;
      }
      case "close": {
        const name = await s(0);
        await this.closeStream(name);
        return 0;
      }
      case "fflush":
        return 0;
      case "asort":
      case "asorti": {
        const src = this.arrArg(a[0]);
        const vals = e.name === "asort" ? [...src.values()] : [...src.keys()].map((k) => new StrNum(k));
        vals.sort((x, y) => {
          if (numLike(x) && numLike(y)) return toNum(x) - toNum(y);
          const p = this.str(x);
          const q = this.str(y);
          return p < q ? -1 : p > q ? 1 : 0;
        });
        const dest = a.length > 1 ? this.arrArg(a[1]) : src;
        dest.clear();
        vals.forEach((v, k) => dest.set(String(k + 1), v));
        return vals.length;
      }
      default:
        throw new AwkError(`fatal: function \`${e.name}' not supported`);
    }
  }

  arrArg(node) {
    if (!node || node.type !== "var") throw new AwkError("fatal: split: second argument is not an array");
    return this.getArr(node.name);
  }

  format(fmt, vals) {
    return cformat(fmt, vals, {
      num: (v) => toNum(v ?? UNINIT),
      str: (v) => (typeof v === "number" ? this.outStr(v) : this.str(v ?? UNINIT)),
    });
  }

  // ---------------- input

  async getline(e) {
    let text;
    if (e.src === "main") {
      text = await this.input.next();
      if (text === null) return 0;
      this.g.set("NR", toNum(this.g.get("NR")) + 1);
      this.g.set("FNR", toNum(this.g.get("FNR")) + 1);
    } else {
      const key = e.src === "file" ? this.str(await this.eval(e.file)) : this.str(await this.eval(e.cmd));
      let rd = this.readers.get(key);
      if (!rd) {
        let content;
        if (e.src === "file") {
          if (key === "-" || key === "/dev/stdin") content = await this.io.stdin();
          else {
            const res = this.io.sys.fs.read(this.io.abs(key), this.io.ctx);
            if (res.error) return -1;
            content = res.text;
          }
        } else {
          await this.flushAll();
          content = (await this.io.capture(key)).out;
        }
        rd = { recs: this.records(content), k: 0 };
        this.readers.set(key, rd);
      }
      if (rd.k >= rd.recs.length) return 0;
      text = rd.recs[rd.k++];
      if (e.src === "cmd") this.g.set("NR", toNum(this.g.get("NR")) + 1);
    }
    if (e.v) await this.assignTo(e.v, new StrNum(text));
    else this.setRecord(text);
    return 1;
  }

  records(text) {
    const rs = this.str(this.g.get("RS"));
    if (text === "") return [];
    if (rs === "\n") {
      const a = text.split("\n");
      if (a[a.length - 1] === "") a.pop();
      return a;
    }
    if (rs === "") {
      const t = text.replace(/^\n+/, "").replace(/\n+$/, "");
      return t === "" ? [] : t.split(/\n\n+/);
    }
    const parts = rs.length === 1 ? text.split(rs) : text.split(this.regex(rs));
    if (parts[parts.length - 1] === "" || parts[parts.length - 1] === "\n") parts.pop();
    return parts;
  }

  makeInput(operands) {
    const self = this;
    let fileIdx = 0;
    let recs = null;
    let k = 0;
    let usedAny = false;
    return {
      skipFile() {
        recs = null;
      },
      async next() {
        for (;;) {
          if (recs && k < recs.length) return recs[k++];
          recs = null;
          const argc = Math.trunc(toNum(self.g.get("ARGC")));
          const argv = self.g.get("ARGV");
          let opened = false;
          while (fileIdx + 1 < argc) {
            fileIdx++;
            const v = argv.get(String(fileIdx));
            if (v === undefined) continue;
            const name = self.str(v);
            if (name === "") continue;
            if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(name)) {
              self.assignArg(name);
              continue;
            }
            usedAny = true;
            let text;
            if (name === "-" || name === "/dev/stdin") text = await self.io.stdin();
            else {
              const res = self.io.sys.fs.read(self.io.abs(name), self.io.ctx);
              if (res.error) {
                self.io.err(`awk: fatal: cannot open file \`${name}' for reading: ${res.error}\n`);
                self.exitCode = 2;
                continue;
              }
              text = res.text;
            }
            self.g.set("FILENAME", name);
            self.g.set("FNR", 0);
            recs = self.records(text);
            k = 0;
            opened = true;
            break;
          }
          if (opened) continue;
          if (!usedAny) {
            usedAny = true;
            self.g.set("FNR", 0);
            recs = self.records(await self.io.stdin());
            k = 0;
            continue;
          }
          return null;
        }
      },
    };
  }

  // ---------------- output

  async emit(redir, text) {
    if (!redir) {
      this.io.out(text);
      return;
    }
    const target = this.str(await this.eval(redir.target));
    if (redir.op === "|") {
      this.pipes.set(target, (this.pipes.get(target) ?? "") + text);
      return;
    }
    if (target === "/dev/stdout" || target === "-") {
      this.io.out(text);
      return;
    }
    if (target === "/dev/stderr") {
      this.io.err(text);
      return;
    }
    let f = this.outFiles.get(target);
    if (!f) {
      const path = this.io.abs(target);
      const err = this.io.sys.fs.writeError(path, this.io.ctx);
      if (err) throw new AwkError(`fatal: can't redirect to \`${target}' (${err})`);
      f = { path, append: redir.op === ">>", buf: "" };
      this.outFiles.set(target, f);
    }
    f.buf += text;
  }

  async closeStream(name) {
    const f = this.outFiles.get(name);
    if (f) {
      const err = this.io.sys.fs.write(f.path, f.buf, this.io.ctx, { append: f.append });
      if (err) this.io.err(`awk: close of \`${name}' failed: ${err}\n`);
      this.outFiles.delete(name);
    }
    if (this.pipes.has(name)) {
      const input = this.pipes.get(name);
      this.pipes.delete(name);
      await this.io.pipeTo(name, input);
    }
    this.readers.delete(name);
  }

  async flushAll() {
    for (const name of [...this.outFiles.keys()]) {
      const f = this.outFiles.get(name);
      const err = this.io.sys.fs.write(f.path, f.buf, this.io.ctx, { append: f.append });
      if (err) this.io.err(`awk: write to \`${name}' failed: ${err}\n`);
      f.buf = "";
      f.append = true;
    }
  }

  async finish() {
    await this.flushAll();
    for (const name of [...this.pipes.keys()]) await this.closeStream(name);
  }

  // ---------------- statements

  async exec(s) {
    this.tick();
    switch (s.type) {
      case "block":
        for (const x of s.body) await this.exec(x);
        return;
      case "expr":
        await this.eval(s.e);
        return;
      case "print": {
        let text;
        if (!s.args.length) text = this.rec;
        else {
          const parts = [];
          for (const a of s.args) parts.push(this.outStr(await this.eval(a)));
          text = parts.join(this.str(this.g.get("OFS")));
        }
        await this.emit(s.redir, text + this.str(this.g.get("ORS")));
        return;
      }
      case "printf": {
        const fmt = this.str(await this.eval(s.args[0]));
        const vals = [];
        for (let k = 1; k < s.args.length; k++) vals.push(await this.eval(s.args[k]));
        await this.emit(s.redir, this.format(fmt, vals));
        return;
      }
      case "if":
        if (truthy(await this.eval(s.cond))) await this.exec(s.then);
        else if (s.else) await this.exec(s.else);
        return;
      case "while":
        while (truthy(await this.eval(s.cond))) {
          try {
            await this.exec(s.body);
          } catch (sig) {
            if (sig instanceof BreakSig) break;
            if (!(sig instanceof ContinueSig)) throw sig;
          }
        }
        return;
      case "do":
        do {
          try {
            await this.exec(s.body);
          } catch (sig) {
            if (sig instanceof BreakSig) break;
            if (!(sig instanceof ContinueSig)) throw sig;
          }
        } while (truthy(await this.eval(s.cond)));
        return;
      case "for":
        if (s.init) await this.exec(s.init);
        while (!s.cond || truthy(await this.eval(s.cond))) {
          try {
            await this.exec(s.body);
          } catch (sig) {
            if (sig instanceof BreakSig) break;
            if (!(sig instanceof ContinueSig)) throw sig;
          }
          if (s.step) await this.exec(s.step);
        }
        return;
      case "forin": {
        const arr = this.getArr(s.arr);
        for (const key of [...arr.keys()]) {
          if (!arr.has(key)) continue;
          this.setVar(s.v, new StrNum(key));
          try {
            await this.exec(s.body);
          } catch (sig) {
            if (sig instanceof BreakSig) break;
            if (!(sig instanceof ContinueSig)) throw sig;
          }
        }
        return;
      }
      case "delete": {
        const arr = this.getArr(s.name);
        if (s.subs) arr.delete(await this.subKey(s.subs));
        else arr.clear();
        return;
      }
      case "next":
        throw new NextSignal();
      case "nextfile":
        throw new NextFileSignal();
      case "break":
        throw new BreakSig();
      case "continue":
        throw new ContinueSig();
      case "exit":
        throw new ExitSig(s.e ? Math.trunc(toNum(await this.eval(s.e))) : null);
      case "return":
        throw new ReturnSig(s.e ? await this.eval(s.e) : UNINIT);
      default:
        throw new AwkError(`internal: unknown statement ${s.type}`);
    }
  }

  async run(operands) {
    const { begin, end, rules } = this.prog;
    this.input = this.makeInput(operands);
    let exiting = false;
    try {
      for (const b of begin) await this.exec(b);
    } catch (sig) {
      if (!(sig instanceof ExitSig)) throw sig;
      if (sig.code !== null) this.exitCode = sig.code;
      exiting = true;
    }
    if (!exiting && (rules.length || end.length)) {
      try {
        for (;;) {
          const text = await this.input.next();
          if (text === null) break;
          this.g.set("NR", toNum(this.g.get("NR")) + 1);
          this.g.set("FNR", toNum(this.g.get("FNR")) + 1);
          this.setRecord(text);
          try {
            for (const r of rules) await this.rule(r);
          } catch (sig) {
            if (sig instanceof NextFileSignal) {
              this.input.skipFile();
              continue;
            }
            if (!(sig instanceof NextSignal)) throw sig;
          }
        }
      } catch (sig) {
        if (!(sig instanceof ExitSig)) throw sig;
        if (sig.code !== null) this.exitCode = sig.code;
      }
    }
    try {
      for (const b of end) await this.exec(b);
    } catch (sig) {
      if (!(sig instanceof ExitSig)) throw sig;
      if (sig.code !== null) this.exitCode = sig.code;
    }
    await this.finish();
    return this.exitCode;
  }

  async rule(r) {
    let hit;
    if (!r.pattern) hit = true;
    else if (!r.pattern2) hit = truthy(await this.eval(r.pattern));
    else if (r.inRange) {
      hit = true;
      if (truthy(await this.eval(r.pattern2))) r.inRange = false;
    } else if (truthy(await this.eval(r.pattern))) {
      hit = true;
      r.inRange = !truthy(await this.eval(r.pattern2));
    } else hit = false;
    if (!hit) return;
    if (r.action) await this.exec(r.action);
    else this.io.out(this.rec + this.str(this.g.get("ORS")));
  }
}

class LazyArr {
  constructor(m) {
    this.m = m;
    this.used = false;
  }
}

function reSplit(text, re) {
  const out = [];
  let last = 0;
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m[0] === "") {
      re.lastIndex++;
      if (re.lastIndex > text.length) break;
      continue;
    }
    out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out;
}

function arith(op, a, b) {
  switch (op) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "/":
      if (b === 0) throw new AwkError("fatal: division by zero attempted");
      return a / b;
    case "%":
      if (b === 0) throw new AwkError("fatal: division by zero attempted in `%'");
      return a % b;
    default:
      return a ** b;
  }
}

function expandRepl(repl, m) {
  let out = "";
  for (let i = 0; i < repl.length; i++) {
    const c = repl[i];
    if (c === "\\" && (repl[i + 1] === "&" || repl[i + 1] === "\\")) {
      out += repl[++i];
      continue;
    }
    out += c === "&" ? m : c;
  }
  return out;
}

// ---------------------------------------------------------------- entry

export async function runAwk(args, io) {
  let fs = null;
  const assigns = [];
  const progFiles = [];
  let k = 0;
  for (; k < args.length; k++) {
    const a = args[k];
    if (a === "--") {
      k++;
      break;
    }
    if (a === "--version" || a === "-W" || a === "-V") {
      io.out("GNU Awk 5.2.1, API 3.2, PMA Avon 8-g1\n");
      return 0;
    }
    if (a === "-F") fs = args[++k];
    else if (a.startsWith("-F")) fs = a.slice(2);
    else if (a === "-v") assigns.push(args[++k]);
    else if (a.startsWith("-v")) assigns.push(a.slice(2));
    else if (a === "-f") progFiles.push(args[++k]);
    else if (a.startsWith("--field-separator=")) fs = a.slice(18);
    else if (a.startsWith("--assign=")) assigns.push(a.slice(9));
    else if (a === "-e" || a === "--source") progFiles.push({ inline: args[++k] });
    else if (a.startsWith("-") && a.length > 1) {
      io.err(`awk: option -${a.slice(1)} is not supported here\n`);
      return 2;
    } else break;
  }
  let src;
  if (progFiles.length) {
    const parts = [];
    for (const pf of progFiles) {
      if (pf && typeof pf === "object") {
        parts.push(pf.inline);
        continue;
      }
      const res = io.sys.fs.read(io.abs(pf ?? ""), io.ctx);
      if (res.error) {
        io.err(`awk: fatal: can't open source file \`${pf}' for reading: ${res.error}\n`);
        return 2;
      }
      parts.push(res.text);
    }
    src = parts.join("\n");
  } else {
    if (k >= args.length) {
      io.err("usage: awk [POSIX or GNU style options] -f progfile [--] file ...\nusage: awk [POSIX or GNU style options] [--] 'program' file ...\n");
      return 2;
    }
    src = args[k++];
  }
  for (const a of assigns) {
    if (!a || !/^[A-Za-z_][A-Za-z0-9_]*=/.test(a)) {
      io.err(`awk: fatal: \`${a}' is not a legal variable name\n`);
      return 2;
    }
  }
  let prog;
  try {
    prog = new Parser(lex(src)).program();
  } catch (e) {
    if (e instanceof AwkError) {
      io.err(e.userMessage);
      return 2;
    }
    throw e;
  }
  const operands = args.slice(k);
  const awk = new Awk(prog, io, { assigns, operands });
  if (fs !== null) awk.g.set("FS", fs === "t" ? "\t" : unescapeC(fs).text);
  try {
    return await awk.run(operands);
  } catch (e) {
    if (e instanceof AwkError) {
      await awk.finish().catch(() => {});
      io.err(e.userMessage);
      return e.code;
    }
    if (e instanceof NextSignal || e instanceof BreakSig || e instanceof ContinueSig || e instanceof ReturnSig) {
      io.err("awk: fatal: control statement used outside its context\n");
      return 2;
    }
    throw e;
  }
}
