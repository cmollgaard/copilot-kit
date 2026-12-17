// A small POSIX-style shell for the practice host simulator. It parses and runs
// the command strings that agents send through hostctl.mjs.

export class ExitSignal {
  constructor(code) {
    this.code = code;
  }
}

class LoopSignal {
  constructor(kind) {
    this.kind = kind;
  }
}

export class ShellError extends Error {
  constructor(message, code = 1) {
    super(message);
    this.userMessage = message;
    this.code = code;
  }
}

const OPS = ["2>&1", "1>&2", "&>>", "2>>", ">&2", "<<<", "<<-", "&&", "||", ";;", "<<", ">>", "&>", "2>", "1>", "|", ";", "&", "<", ">", "(", ")"];
const REDIR_OPS = new Set([">", ">>", "<", "2>", "2>>", "&>", "&>>", "2>&1", "1>&2", ">&2", "1>", "<<", "<<-", "<<<"]);
const BREAK_CHARS = new Set([" ", "\t", "\n", "\r", ";", "|", "&", "<", ">", "(", ")"]);

export class Stdin {
  constructor(text, loader = null) {
    this.text = text;
    this.pos = 0;
    this.loader = loader;
  }

  async ensure() {
    if (this.text === null) {
      this.text = this.loader ? await this.loader() : "";
      this.loader = null;
    }
  }

  async readAll() {
    await this.ensure();
    const s = this.text.slice(this.pos);
    this.pos = this.text.length;
    return s;
  }

  async readLine() {
    await this.ensure();
    if (this.pos >= this.text.length) return null;
    const end = this.text.indexOf("\n", this.pos);
    let line;
    if (end < 0) {
      line = this.text.slice(this.pos);
      this.pos = this.text.length;
    } else {
      line = this.text.slice(this.pos, end);
      this.pos = end + 1;
    }
    return line;
  }
}

// ---------------------------------------------------------------- lexer

function findParen(src, j) {
  let depth = 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "'") {
      const e = src.indexOf("'", j + 1);
      j = e < 0 ? src.length : e + 1;
      continue;
    }
    if (c === '"') {
      j = skipDouble(src, j + 1);
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return j;
    }
    j++;
  }
  return src.length;
}

function skipDouble(src, j) {
  while (j < src.length && src[j] !== '"') {
    if (src[j] === "\\") j += 2;
    else if (src[j] === "$" && src[j + 1] === "(") j = findParen(src, j + 2) + 1;
    else j++;
  }
  return j + 1;
}

function findArithEnd(src, j) {
  let depth = 0;
  while (j < src.length) {
    const c = src[j];
    if (c === "(") depth++;
    else if (c === ")") {
      if (depth === 0) return src[j + 1] === ")" ? j : -1;
      depth--;
    }
    j++;
  }
  return -1;
}

function findBrace(src, j) {
  let depth = 1;
  while (j < src.length) {
    const c = src[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return j;
    }
    j++;
  }
  return src.length;
}

function findBacktick(src, j) {
  while (j < src.length && src[j] !== "`") {
    if (src[j] === "\\") j++;
    j++;
  }
  return j;
}

function lexDollar(src, i, q) {
  const nx = src[i + 1];
  if (nx === "(" && src[i + 2] === "(") {
    const end = findArithEnd(src, i + 3);
    if (end > 0) return { seg: { t: "arith", v: src.slice(i + 3, end), q }, end: end + 2 };
  }
  if (nx === "(") {
    const end = findParen(src, i + 2);
    return { seg: { t: "cmd", v: src.slice(i + 2, end), q }, end: end + 1 };
  }
  if (nx === "{") {
    const end = findBrace(src, i + 2);
    return { seg: { t: "var", v: src.slice(i + 2, end), q, braced: true }, end: end + 1 };
  }
  if (nx === "'" && !q) {
    let j = i + 2;
    let out = "";
    const map = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', 0: "\0", e: "\x1b", a: "\x07" };
    while (j < src.length && src[j] !== "'") {
      if (src[j] === "\\" && j + 1 < src.length) {
        out += map[src[j + 1]] ?? "\\" + src[j + 1];
        j += 2;
      } else {
        out += src[j];
        j++;
      }
    }
    return { seg: { t: "lit", v: out, q: true }, end: j + 1 };
  }
  const m = /^([A-Za-z_][A-Za-z0-9_]*|[0-9]|[?$#@*!-])/.exec(src.slice(i + 1, i + 80));
  if (m) return { seg: { t: "var", v: m[1], q }, end: i + 1 + m[1].length };
  return null;
}

function lexDouble(src, i, segs, untilEnd = false) {
  let lit = "";
  let pushed = false;
  const flush = () => {
    segs.push({ t: "lit", v: lit, q: true });
    lit = "";
    pushed = true;
  };
  while (i < src.length && (untilEnd || src[i] !== '"')) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length && ("$`\\\n".includes(src[i + 1]) || (!untilEnd && src[i + 1] === '"'))) {
      if (src[i + 1] !== "\n") lit += src[i + 1];
      i += 2;
      continue;
    }
    if (c === "$") {
      const r = lexDollar(src, i, true);
      if (r) {
        if (lit) flush();
        segs.push(r.seg);
        pushed = true;
        i = r.end;
        continue;
      }
    }
    if (c === "`") {
      if (lit) flush();
      const end = findBacktick(src, i + 1);
      segs.push({ t: "cmd", v: src.slice(i + 1, end), q: true });
      pushed = true;
      i = end + 1;
      continue;
    }
    lit += c;
    i++;
  }
  if (lit || !pushed) flush();
  return i + 1;
}

function lexWord(src, i) {
  const segs = [];
  let lit = "";
  const flush = () => {
    if (lit) {
      segs.push({ t: "lit", v: lit, q: false });
      lit = "";
    }
  };
  while (i < src.length) {
    const c = src[i];
    if (BREAK_CHARS.has(c)) break;
    if (c === "\\") {
      if (src[i + 1] === "\n") {
        i += 2;
        continue;
      }
      flush();
      if (i + 1 < src.length) segs.push({ t: "lit", v: src[i + 1], q: true });
      i += 2;
      continue;
    }
    if (c === "'") {
      flush();
      const end = src.indexOf("'", i + 1);
      const stop = end < 0 ? src.length : end;
      segs.push({ t: "lit", v: src.slice(i + 1, stop), q: true });
      i = stop + 1;
      continue;
    }
    if (c === '"') {
      flush();
      i = lexDouble(src, i + 1, segs);
      continue;
    }
    if (c === "$") {
      const r = lexDollar(src, i, false);
      if (r) {
        flush();
        segs.push(r.seg);
        i = r.end;
        continue;
      }
    }
    if (c === "`") {
      flush();
      const end = findBacktick(src, i + 1);
      segs.push({ t: "cmd", v: src.slice(i + 1, end), q: false });
      i = end + 1;
      continue;
    }
    lit += c;
    i++;
  }
  flush();
  return [segs, i];
}

export function lex(src) {
  const tokens = [];
  const pending = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t" || c === "\r") {
      i++;
      continue;
    }
    if (c === "\\" && src[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (c === "#") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "\n") {
      tokens.push({ op: "\n" });
      i++;
      for (const h of pending) {
        const lines = [];
        while (i < n) {
          let end = src.indexOf("\n", i);
          if (end < 0) end = n;
          let line = src.slice(i, end);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          i = end + 1;
          const cmp = h.strip ? line.replace(/^\t+/, "") : line;
          if (cmp === h.delim) break;
          lines.push(h.strip ? line.replace(/^\t+/, "") : line);
        }
        h.tok.heredoc = { body: lines.length ? lines.join("\n") + "\n" : "", quoted: h.quoted };
      }
      pending.length = 0;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (op) {
      tokens.push({ op });
      i += op.length;
      if (op === "<<" || op === "<<-") {
        while (i < n && (src[i] === " " || src[i] === "\t")) i++;
        const [word, j] = lexWord(src, i);
        i = j;
        const tok = { word, heredoc: { body: "", quoted: false } };
        tokens.push(tok);
        pending.push({ tok, delim: word.map((s) => s.v).join(""), quoted: word.some((s) => s.q), strip: op === "<<-" });
      }
      continue;
    }
    const [word, j] = lexWord(src, i);
    i = j === i ? i + 1 : j;
    tokens.push({ word });
  }
  return tokens;
}

// ---------------------------------------------------------------- parser

const isOp = (tok, v) => !!tok && tok.op === v;
const plain = (tok) => (tok && tok.word && tok.word.length === 1 && tok.word[0].t === "lit" && !tok.word[0].q ? tok.word[0].v : null);

export function parse(tokens) {
  const p = { t: tokens, i: 0 };
  const list = parseList(p, new Set());
  if (p.i < p.t.length) {
    const t = p.t[p.i];
    throw new SyntaxError(`syntax error near unexpected token \`${t.op ?? plain(t) ?? "word"}'`);
  }
  return list;
}

function skipNewlines(p) {
  while (isOp(p.t[p.i], "\n")) p.i++;
}

function parseList(p, stops) {
  const items = [];
  for (;;) {
    while (isOp(p.t[p.i], "\n") || isOp(p.t[p.i], ";")) p.i++;
    const tok = p.t[p.i];
    if (!tok || tok.op === ")" || tok.op === ";;") break;
    const w = plain(tok);
    if (w && stops.has(w)) break;
    const ao = parseAndOr(p, stops);
    if (!ao) break;
    items.push(ao);
    const sep = p.t[p.i];
    if (sep && (sep.op === ";" || sep.op === "\n" || sep.op === "&")) p.i++;
    else break;
  }
  return { type: "list", items };
}

function parseAndOr(p, stops) {
  const first = parsePipeline(p, stops);
  if (!first) return null;
  const rest = [];
  while (p.t[p.i] && (p.t[p.i].op === "&&" || p.t[p.i].op === "||")) {
    const op = p.t[p.i].op;
    p.i++;
    skipNewlines(p);
    const pl = parsePipeline(p, stops);
    if (!pl) throw new SyntaxError(`syntax error near unexpected token \`${op}'`);
    rest.push({ op, pl });
  }
  return { first, rest };
}

function parsePipeline(p, stops) {
  let neg = false;
  if (plain(p.t[p.i]) === "!") {
    neg = true;
    p.i++;
  }
  const first = parseCommand(p, stops);
  if (!first) return null;
  const cmds = [first];
  while (isOp(p.t[p.i], "|")) {
    p.i++;
    skipNewlines(p);
    const c = parseCommand(p, stops);
    if (!c) throw new SyntaxError("syntax error near unexpected token `|'");
    cmds.push(c);
  }
  return { neg, cmds };
}

function expectWord(p, w, ctxWord) {
  if (plain(p.t[p.i]) !== w) throw new SyntaxError(`syntax error: unexpected end of file (expecting "${w}" for "${ctxWord}")`);
  p.i++;
}

function parseRedirect(p) {
  const op = p.t[p.i++].op;
  if (op === "2>&1" || op === "1>&2" || op === ">&2") return { op };
  const t = p.t[p.i];
  if (!t || !t.word) throw new SyntaxError("syntax error near unexpected token `newline'");
  p.i++;
  if (op === "<<" || op === "<<-") return { op: "<<", heredoc: t.heredoc };
  return { op, target: t.word };
}

function withRedirects(p, node) {
  node.redirs = [];
  while (p.t[p.i] && REDIR_OPS.has(p.t[p.i].op)) node.redirs.push(parseRedirect(p));
  return node;
}

function parseCommand(p, stops) {
  const tok = p.t[p.i];
  if (!tok) return null;
  const w = plain(tok);
  if (w === "if") {
    p.i++;
    const clauses = [];
    const cond = parseList(p, new Set(["then"]));
    expectWord(p, "then", "if");
    clauses.push({ cond, body: parseList(p, new Set(["elif", "else", "fi"])) });
    let elseBody = null;
    for (;;) {
      const k = plain(p.t[p.i]);
      if (k === "elif") {
        p.i++;
        const c = parseList(p, new Set(["then"]));
        expectWord(p, "then", "elif");
        clauses.push({ cond: c, body: parseList(p, new Set(["elif", "else", "fi"])) });
      } else if (k === "else") {
        p.i++;
        elseBody = parseList(p, new Set(["fi"]));
      } else if (k === "fi") {
        p.i++;
        break;
      } else throw new SyntaxError('syntax error: unexpected end of file (expecting "fi")');
    }
    return withRedirects(p, { type: "if", clauses, elseBody });
  }
  if (w === "for") {
    p.i++;
    const name = plain(p.t[p.i++]);
    if (!name) throw new SyntaxError("syntax error near `for'");
    let words = null;
    skipNewlines(p);
    if (plain(p.t[p.i]) === "in") {
      p.i++;
      words = [];
      while (p.t[p.i] && p.t[p.i].word) words.push(p.t[p.i++].word);
    }
    while (isOp(p.t[p.i], ";") || isOp(p.t[p.i], "\n")) p.i++;
    expectWord(p, "do", "for");
    const body = parseList(p, new Set(["done"]));
    expectWord(p, "done", "for");
    return withRedirects(p, { type: "for", name, words, body });
  }
  if (w === "while" || w === "until") {
    p.i++;
    const cond = parseList(p, new Set(["do"]));
    expectWord(p, "do", w);
    const body = parseList(p, new Set(["done"]));
    expectWord(p, "done", w);
    return withRedirects(p, { type: "while", until: w === "until", cond, body });
  }
  if (w === "{") {
    p.i++;
    const body = parseList(p, new Set(["}"]));
    expectWord(p, "}", "{");
    return withRedirects(p, { type: "group", body });
  }
  if (tok.op === "(") {
    p.i++;
    const body = parseList(p, new Set());
    if (!isOp(p.t[p.i], ")")) throw new SyntaxError("syntax error: expected `)'");
    p.i++;
    return withRedirects(p, { type: "group", body, subshell: true });
  }
  if (w === "[[") {
    p.i++;
    const args = [];
    for (;;) {
      const t = p.t[p.i];
      if (!t || t.op === "\n") throw new SyntaxError("syntax error in conditional expression");
      p.i++;
      if (plain(t) === "]]") break;
      args.push(t.op ? { opword: t.op } : t.word);
    }
    return withRedirects(p, { type: "dbltest", args });
  }
  const assigns = [];
  const args = [];
  const redirs = [];
  for (;;) {
    const t = p.t[p.i];
    if (!t) break;
    if (t.word) {
      const first = t.word[0];
      if (!args.length && first && first.t === "lit" && !first.q && /^[A-Za-z_][A-Za-z0-9_]*=/.test(first.v)) assigns.push(t.word);
      else args.push(t.word);
      p.i++;
      continue;
    }
    if (REDIR_OPS.has(t.op)) {
      redirs.push(parseRedirect(p));
      continue;
    }
    break;
  }
  if (!assigns.length && !args.length && !redirs.length) {
    const t = p.t[p.i];
    if (t && t.op && t.op !== "\n" && t.op !== ";" && t.op !== ")") throw new SyntaxError(`syntax error near unexpected token \`${t.op}'`);
    return null;
  }
  return { type: "simple", assigns, args, redirs };
}

// ---------------------------------------------------------------- helpers

export function globToRegex(glob, { anchored = true, slash = false } = {}) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "\\" && i + 1 < glob.length) {
      re += glob[i + 1].replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
      i++;
    } else if (c === "*") re += slash ? ".*" : "[^/]*";
    else if (c === "?") re += slash ? "." : "[^/]";
    else if (c === "[") {
      const end = glob.indexOf("]", i + 2);
      if (end < 0) re += "\\[";
      else {
        let body = glob.slice(i + 1, end);
        if (body.startsWith("!")) body = "^" + body.slice(1);
        re += "[" + body.replace(/\\/g, "\\\\") + "]";
        i = end;
      }
    } else re += c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  }
  return new RegExp(anchored ? `^${re}$` : re, "s");
}

const escapeGlob = (s) => s.replace(/[*?[\]\\]/g, "\\$&");

function braceExpand(segs) {
  for (let k = 0; k < segs.length; k++) {
    const s = segs[k];
    if (s.t !== "lit" || s.q) continue;
    const v = s.v;
    for (let a = 0; a < v.length; a++) {
      if (v[a] !== "{" || (a > 0 && v[a - 1] === "$")) continue;
      let depth = 0;
      let b = a;
      const commas = [];
      for (; b < v.length; b++) {
        if (v[b] === "{") depth++;
        else if (v[b] === "}") {
          depth--;
          if (depth === 0) break;
        } else if (v[b] === "," && depth === 1) commas.push(b);
      }
      if (b >= v.length) break;
      const inner = v.slice(a + 1, b);
      let alts = null;
      if (commas.length) {
        alts = [];
        let start = a + 1;
        for (const c of commas) {
          alts.push(v.slice(start, c));
          start = c + 1;
        }
        alts.push(v.slice(start, b));
      } else {
        const m = /^(-?\d+)\.\.(-?\d+)$/.exec(inner);
        if (m) {
          const x = Number(m[1]);
          const y = Number(m[2]);
          alts = [];
          for (let z = x; x <= y ? z <= y : z >= y; z += x <= y ? 1 : -1) alts.push(String(z));
        }
      }
      if (!alts) continue;
      const before = v.slice(0, a);
      const after = v.slice(b + 1);
      const out = [];
      for (const alt of alts) {
        const next = [...segs.slice(0, k), { t: "lit", v: before + alt + after, q: false }, ...segs.slice(k + 1)];
        out.push(...braceExpand(next));
      }
      return out;
    }
  }
  return [segs];
}

function cloneSt(st) {
  return { cwd: st.cwd, env: { ...st.env }, opts: { ...st.opts }, positional: [...st.positional], last: st.last };
}

// ---------------------------------------------------------------- interpreter

export class Shell {
  constructor(sys) {
    this.sys = sys;
    this.steps = 0;
  }

  newContext({ user = "ops", env = {}, cwd = "/home/ops", stdin, out }) {
    return { st: { cwd, env, opts: {}, positional: [], last: 0 }, user, stdin, out };
  }

  async run(src, ctx) {
    let ast;
    try {
      ast = parse(lex(src));
    } catch (e) {
      if (e instanceof SyntaxError) {
        ctx.out[2](`bash: -c: line 1: ${e.message}\n`);
        ctx.st.last = 2;
        return 2;
      }
      throw e;
    }
    try {
      return await this.execList(ast, ctx, false);
    } catch (e) {
      if (e instanceof ExitSignal) return e.code;
      if (e instanceof LoopSignal) return 0;
      if (e instanceof ShellError) {
        ctx.out[2](e.userMessage);
        ctx.st.last = e.code;
        return e.code;
      }
      throw e;
    }
  }

  async execList(list, ctx, inCond) {
    let code = 0;
    for (const ao of list.items) code = await this.execAndOr(ao, ctx, inCond);
    return code;
  }

  async execAndOr(ao, ctx, inCond) {
    const all = [ao.first, ...ao.rest.map((r) => r.pl)];
    let code = await this.execPipeline(ao.first, ctx, inCond || ao.rest.length > 0);
    let lastIdx = 0;
    for (let k = 0; k < ao.rest.length; k++) {
      const { op, pl } = ao.rest[k];
      if ((op === "&&" && code === 0) || (op === "||" && code !== 0)) {
        code = await this.execPipeline(pl, ctx, inCond || k < ao.rest.length - 1);
        lastIdx = k + 1;
      }
    }
    ctx.st.last = code;
    if (code !== 0 && ctx.st.opts.errexit && !inCond && lastIdx === ao.rest.length && !all[lastIdx].neg) throw new ExitSignal(code);
    return code;
  }

  async execPipeline(pl, ctx, inCond) {
    const n = pl.cmds.length;
    let code;
    if (n === 1) code = await this.execCommand(pl.cmds[0], ctx, inCond);
    else {
      let input = null;
      const codes = [];
      for (let k = 0; k < n; k++) {
        const last = k === n - 1;
        let buf = "";
        const c2 = {
          ...ctx,
          st: last ? ctx.st : cloneSt(ctx.st),
          stdin: input === null ? ctx.stdin : new Stdin(input),
          out: last ? ctx.out : { 1: (s) => (buf += s), 2: ctx.out[2] },
        };
        let c;
        try {
          c = await this.execCommand(pl.cmds[k], c2, true);
        } catch (e) {
          if (e instanceof ExitSignal) c = e.code;
          else throw e;
        }
        codes.push(c);
        input = buf;
      }
      code = codes[n - 1];
      if (ctx.st.opts.pipefail) {
        const failed = [...codes].reverse().find((c) => c !== 0);
        if (failed !== undefined) code = failed;
      }
    }
    if (pl.neg) code = code === 0 ? 1 : 0;
    ctx.st.last = code;
    return code;
  }

  guard(ctx) {
    if (++this.steps > 20000) {
      ctx.out[2]("hostctl: the command ran too long and was stopped\n");
      throw new ExitSignal(124);
    }
  }

  async execCommand(node, ctx, inCond) {
    this.guard(ctx);
    if (node.type === "simple") return this.execSimple(node, ctx, inCond);
    const redir = await this.openRedirects(node.redirs || [], ctx);
    if (redir.error) {
      ctx.out[2](redir.error);
      return 1;
    }
    const c = node.subshell ? { ...redir.ctx, st: cloneSt(ctx.st) } : redir.ctx;
    try {
      if (node.type === "group") {
        if (!node.subshell) return await this.execList(node.body, c, inCond);
        try {
          return await this.execList(node.body, c, inCond);
        } catch (e) {
          if (e instanceof ExitSignal) return e.code;
          throw e;
        }
      }
      if (node.type === "dbltest") {
        const args = [];
        for (const a of node.args) args.push(a.opword ?? (await this.expandWord(a, c, { split: false, glob: false }))[0]);
        try {
          return this.evalTest(args, c, true) ? 0 : 1;
        } catch (e) {
          if (!(e instanceof ShellError)) throw e;
          c.out[2](e.userMessage);
          return 2;
        }
      }
      if (node.type === "if") {
        for (const cl of node.clauses) {
          if ((await this.execList(cl.cond, c, true)) === 0) return await this.execList(cl.body, c, inCond);
        }
        return node.elseBody ? await this.execList(node.elseBody, c, inCond) : 0;
      }
      if (node.type === "for") {
        let items = [];
        if (node.words) for (const w of node.words) items.push(...(await this.expandWord(w, c)));
        else items = [...c.st.positional];
        let code = 0;
        for (const it of items) {
          this.guard(c);
          c.st.env[node.name] = it;
          try {
            code = await this.execList(node.body, c, inCond);
          } catch (e) {
            if (!(e instanceof LoopSignal)) throw e;
            if (e.kind === "break") break;
          }
        }
        return code;
      }
      if (node.type === "while") {
        let code = 0;
        let iter = 0;
        for (;;) {
          const cc = await this.execList(node.cond, c, true);
          if (node.until ? cc === 0 : cc !== 0) break;
          try {
            code = await this.execList(node.body, c, inCond);
          } catch (e) {
            if (!(e instanceof LoopSignal)) throw e;
            if (e.kind === "break") break;
          }
          if (++iter > 400) {
            c.out[2]("hostctl: the loop ran too long and was stopped\n");
            throw new ExitSignal(124);
          }
        }
        return code;
      }
      return 0;
    } finally {
      await redir.close();
    }
  }

  async execSimple(node, ctx, inCond) {
    const argv = [];
    for (const w of node.args) argv.push(...(await this.expandWord(w, ctx)));
    const assigns = [];
    for (const w of node.assigns) {
      const text = (await this.expandWord(w, ctx, { split: false, glob: false }))[0];
      const eq = text.indexOf("=");
      assigns.push([text.slice(0, eq), text.slice(eq + 1)]);
    }
    const redir = await this.openRedirects(node.redirs, ctx);
    if (redir.error) {
      ctx.out[2](redir.error);
      ctx.st.last = 1;
      return 1;
    }
    try {
      if (!argv.length) {
        for (const [k, v] of assigns) ctx.st.env[k] = v;
        return 0;
      }
      let c2 = redir.ctx;
      if (assigns.length) c2 = { ...c2, st: { ...c2.st, env: { ...c2.st.env, ...Object.fromEntries(assigns) } } };
      return await this.dispatch(argv, c2, inCond);
    } finally {
      await redir.close();
    }
  }

  async openRedirects(redirs, ctx) {
    if (!redirs.length) return { ctx, close: async () => {} };
    const out = { 1: ctx.out[1], 2: ctx.out[2] };
    let stdin = ctx.stdin;
    const files = [];
    for (const r of redirs) {
      if (r.op === "2>&1") {
        out[2] = out[1];
        continue;
      }
      if (r.op === "1>&2" || r.op === ">&2") {
        out[1] = out[2];
        continue;
      }
      if (r.op === "<<") {
        let body = r.heredoc?.body ?? "";
        if (!r.heredoc?.quoted) {
          const segs = [];
          lexDouble(body, 0, segs, true);
          body = (await this.expandSegs(segs, ctx, false, false))[0] ?? "";
        }
        stdin = new Stdin(body);
        continue;
      }
      const target = (await this.expandWord(r.target, ctx, { split: false, glob: false }))[0] ?? "";
      if (r.op === "<<<") {
        stdin = new Stdin(target + "\n");
        continue;
      }
      if (r.op === "<") {
        const res = this.sys.fs.read(this.sys.abs(target, ctx), ctx);
        if (res.error) return { error: `bash: ${target}: ${res.error}\n` };
        stdin = new Stdin(res.binary && this.sys.fs.streamText ? this.sys.fs.streamText(res.entry) : res.text);
        continue;
      }
      const append = r.op === ">>" || r.op === "2>>" || r.op === "&>>";
      let sink;
      if (target === "/dev/null") sink = () => {};
      else if (target === "/dev/stderr") sink = ctx.out[2];
      else if (target === "/dev/stdout") sink = ctx.out[1];
      else {
        const path = this.sys.abs(target, ctx);
        const err = this.sys.fs.writeError(path, ctx);
        if (err) return { error: `bash: ${target}: ${err}\n` };
        const f = { path, append, buf: "" };
        files.push(f);
        sink = (s) => {
          f.buf += s;
        };
      }
      if (r.op === ">" || r.op === ">>" || r.op === "1>") out[1] = sink;
      else if (r.op === "2>" || r.op === "2>>") out[2] = sink;
      else {
        out[1] = sink;
        out[2] = sink;
      }
    }
    return {
      ctx: { ...ctx, out, stdin },
      close: async () => {
        for (const f of files) {
          const err = this.sys.fs.write(f.path, f.buf, ctx, { append: f.append });
          if (err) ctx.out[2](`bash: line 1: write error: ${err}\n`);
        }
      },
    };
  }

  async capture(src, ctx) {
    let buf = "";
    const c2 = { ...ctx, st: cloneSt(ctx.st), out: { 1: (s) => (buf += s), 2: ctx.out[2] } };
    const code = await this.run(src, c2);
    ctx.st.last = code;
    return buf;
  }

  async expandWord(word, ctx, { split = true, glob = true } = {}) {
    const out = [];
    for (const segs of split ? braceExpand(word) : [word]) out.push(...(await this.expandSegs(segs, ctx, split, glob)));
    return out;
  }

  async expandSegs(segs, ctx, split, glob) {
    const fields = [{ text: "", pat: "", hasGlob: false, solid: false }];
    const cur = () => fields[fields.length - 1];
    const add = (s, quoted) => {
      const f = cur();
      f.text += s;
      f.pat += quoted ? escapeGlob(s) : s;
      if (!quoted && /[*?[]/.test(s)) f.hasGlob = true;
      if (quoted || s) f.solid = true;
    };
    for (let k = 0; k < segs.length; k++) {
      const seg = segs[k];
      if (seg.t === "lit") {
        let v = seg.v;
        if (!seg.q && k === 0 && split && (v === "~" || v.startsWith("~/"))) v = (ctx.st.env.HOME || "/home/ops") + v.slice(1);
        add(v, seg.q);
        continue;
      }
      let val = "";
      if (seg.t === "var") val = this.expandVar(seg, ctx);
      else if (seg.t === "cmd") val = (await this.capture(seg.v, ctx)).replace(/\n+$/, "");
      else if (seg.t === "arith") val = String(this.arith(seg.v, ctx));
      if (seg.q || !split) {
        add(val, true);
        continue;
      }
      const parts = val.split(/[ \t\n]+/);
      for (let p = 0; p < parts.length; p++) {
        if (p > 0) fields.push({ text: "", pat: "", hasGlob: false, solid: false });
        if (parts[p]) add(parts[p], false);
      }
    }
    if (!split) return [fields.map((f) => f.text).join("")];
    const result = [];
    for (const f of fields) {
      if (!f.solid) continue;
      if (glob && f.hasGlob) {
        const matches = this.sys.fs.glob(f.pat, ctx);
        if (matches.length) {
          result.push(...matches);
          continue;
        }
      }
      result.push(f.text);
    }
    return result;
  }

  getVar(name, ctx) {
    const st = ctx.st;
    if (name === "?") return String(st.last);
    if (name === "$") return "4242";
    if (name === "#") return String(st.positional.length);
    if (name === "@" || name === "*") return st.positional.join(" ");
    if (name === "0") return "bash";
    if (/^[0-9]+$/.test(name)) return st.positional[Number(name) - 1];
    if (name === "RANDOM") return String(Math.floor(Math.random() * 32768));
    if (name === "PWD") return st.cwd;
    if (name === "HOSTNAME") return this.sys.hostName;
    if (name === "EUID" || name === "UID") return ctx.user === "root" ? "0" : "1000";
    if (name === "USER" && ctx.user !== "ops") return ctx.user;
    return st.env[name];
  }

  expandVar(seg, ctx) {
    if (!seg.braced) {
      const v = this.getVar(seg.v, ctx);
      if (v === undefined && ctx.st.opts.nounset && !/^[?$#@*0-9]$/.test(seg.v)) throw new ShellError(`bash: ${seg.v}: unbound variable\n`, 1);
      return v ?? "";
    }
    const body = seg.v;
    let m = /^#([A-Za-z_][A-Za-z0-9_]*)$/.exec(body);
    if (m) return String((this.getVar(m[1], ctx) ?? "").length);
    m = /^([A-Za-z_][A-Za-z0-9_]*|[0-9]+|[?$#@*])(.*)$/s.exec(body);
    if (!m) return "";
    const [, name, rest] = m;
    const v = this.getVar(name, ctx);
    if (!rest) return v ?? "";
    let mm = /^(:?)([-=+?])(.*)$/s.exec(rest);
    if (mm) {
      const [, colon, op, word] = mm;
      const unset = v === undefined || (colon && v === "");
      const w = word.replace(/^["']|["']$/g, "").replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_, n) => this.getVar(n, ctx) ?? "");
      if (op === "-") return unset ? w : v;
      if (op === "=") {
        if (unset) ctx.st.env[name] = w;
        return unset ? w : v;
      }
      if (op === "+") return unset ? "" : w;
      if (unset) throw new ShellError(`bash: ${name}: ${w || "parameter null or not set"}\n`, 1);
      return v;
    }
    const s = v ?? "";
    mm = /^(##?|%%?)(.*)$/s.exec(rest);
    if (mm) {
      const [, op, pat] = mm;
      const re = globToRegex(pat, { anchored: false, slash: true }).source;
      if (op === "#") return s.replace(new RegExp(`^${re.replace(/\.\*/g, ".*?")}`, "s"), "");
      if (op === "##") return s.replace(new RegExp(`^${re}`, "s"), "");
      if (op === "%") {
        for (let i = s.length; i >= 0; i--) if (new RegExp(`^${re}$`, "s").test(s.slice(i))) return s.slice(0, i);
        return s;
      }
      for (let i = 0; i <= s.length; i++) if (new RegExp(`^${re}$`, "s").test(s.slice(i))) return s.slice(0, i);
      return s;
    }
    mm = /^\/(\/?)([^/]*)(?:\/(.*))?$/s.exec(rest);
    if (mm) {
      const re = new RegExp(globToRegex(mm[2], { anchored: false, slash: true }).source, mm[1] ? "g" : "");
      return s.replace(re, mm[3] ?? "");
    }
    mm = /^:\s*(-?\d+)(?::(\d+))?$/.exec(rest);
    if (mm) {
      let start = Number(mm[1]);
      if (start < 0) start = Math.max(0, s.length + start);
      return mm[2] === undefined ? s.slice(start) : s.slice(start, start + Number(mm[2]));
    }
    return s;
  }

  arith(expr, ctx) {
    const src = expr.replace(/\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g, (_, n) => this.getVar(n, ctx) ?? "0");
    const toks = src.match(/\d+|[A-Za-z_][A-Za-z0-9_]*|<=|>=|==|!=|&&|\|\||[-+*/%()<>!]/g) || [];
    let i = 0;
    const num = (name) => {
      const v = Number(this.getVar(name, ctx) ?? 0);
      return Number.isFinite(v) ? v : 0;
    };
    const primary = () => {
      const t = toks[i++];
      if (t === "(") {
        const v = orExpr();
        i++;
        return v;
      }
      if (t === "-") return -primary();
      if (t === "+") return primary();
      if (t === "!") return primary() ? 0 : 1;
      if (/^\d+$/.test(t ?? "")) return Number(t);
      if (t) return num(t);
      return 0;
    };
    const mul = () => {
      let v = primary();
      while (["*", "/", "%"].includes(toks[i])) {
        const op = toks[i++];
        const r = primary();
        if (op === "*") v *= r;
        else if (r === 0) throw new ShellError("bash: division by 0 (error token is \"0\")\n", 1);
        else v = op === "/" ? Math.trunc(v / r) : v % r;
      }
      return v;
    };
    const add = () => {
      let v = mul();
      while (toks[i] === "+" || toks[i] === "-") v = toks[i++] === "+" ? v + mul() : v - mul();
      return v;
    };
    const cmp = () => {
      let v = add();
      while (["<", ">", "<=", ">=", "==", "!="].includes(toks[i])) {
        const op = toks[i++];
        const r = add();
        v = Number({ "<": v < r, ">": v > r, "<=": v <= r, ">=": v >= r, "==": v === r, "!=": v !== r }[op]);
      }
      return v;
    };
    const andExpr = () => {
      let v = cmp();
      while (toks[i] === "&&") {
        i++;
        const r = cmp();
        v = Number(!!v && !!r);
      }
      return v;
    };
    const orExpr = () => {
      let v = andExpr();
      while (toks[i] === "||") {
        i++;
        const r = andExpr();
        v = Number(!!v || !!r);
      }
      return v;
    };
    return orExpr();
  }

  evalTest(args, ctx, dbl) {
    const fs = this.sys.fs;
    let i = 0;
    const UN = new Set(["-e", "-f", "-d", "-s", "-r", "-w", "-x", "-L", "-h", "-z", "-n", "-p", "-S", "-b", "-c", "-t", "-a", "-O", "-G"]);
    const BIN = new Set(["=", "==", "!=", "<", ">", "-eq", "-ne", "-lt", "-le", "-gt", "-ge", "=~", "-nt", "-ot"]);
    const orE = () => {
      let v = andE();
      while (args[i] === "-o" || (dbl && args[i] === "||")) {
        i++;
        const r = andE();
        v = v || r;
      }
      return v;
    };
    const andE = () => {
      let v = notE();
      while ((args[i] === "-a" && i + 1 < args.length) || (dbl && args[i] === "&&")) {
        i++;
        const r = notE();
        v = v && r;
      }
      return v;
    };
    const notE = () => {
      if (args[i] === "!" && i + 1 < args.length) {
        i++;
        return !notE();
      }
      return prim();
    };
    const prim = () => {
      if (args[i] === "(" && args.length - i > 2) {
        i++;
        const v = orE();
        if (args[i] === ")") i++;
        return v;
      }
      const a = args[i];
      if (i + 2 < args.length + 1 && BIN.has(args[i + 1]) && i + 2 < args.length) {
        const op = args[i + 1];
        const b = args[i + 2];
        i += 3;
        if (op === "=" || op === "==") return dbl ? globToRegex(b, { slash: true }).test(a) : a === b;
        if (op === "!=") return dbl ? !globToRegex(b, { slash: true }).test(a) : a !== b;
        if (op === "<") return a < b;
        if (op === ">") return a > b;
        if (op === "=~") {
          try {
            return new RegExp(b).test(a);
          } catch {
            return false;
          }
        }
        if (op === "-nt" || op === "-ot") return false;
        const x = Number(a);
        const y = Number(b);
        if (!Number.isFinite(x) || !Number.isFinite(y) || a === "" || b === "") throw new ShellError(`bash: [: ${!Number.isFinite(x) || a === "" ? a : b}: integer expression expected\n`, 2);
        return { "-eq": x === y, "-ne": x !== y, "-lt": x < y, "-le": x <= y, "-gt": x > y, "-ge": x >= y }[op];
      }
      if (UN.has(a) && i + 1 < args.length) {
        const b = args[i + 1];
        i += 2;
        if (a === "-z") return b === "";
        if (a === "-n") return b !== "";
        if (a === "-t") return false;
        const st = fs.stat(this.sys.abs(b, ctx));
        if (!st) return false;
        if (a === "-f") return st.type === "file";
        if (a === "-d") return st.type === "dir";
        if (a === "-s") return st.type === "dir" || st.size > 0;
        if (a === "-L" || a === "-h" || a === "-p" || a === "-S" || a === "-b" || a === "-c") return false;
        return true;
      }
      i++;
      return a !== undefined && a !== "";
    };
    if (!args.length) return false;
    return orE();
  }

  async dispatch(argv, ctx, inCond = false) {
    let [name, ...args] = argv;
    if (name.includes("/") && !name.startsWith("./")) name = name.slice(name.lastIndexOf("/") + 1);
    const sys = this.sys;
    switch (name) {
      case "sudo":
        return this.runSudo(args, ctx, inCond);
      case "timeout": {
        let k = 0;
        while (args[k]?.startsWith("-")) k += ["-s", "-k", "--signal", "--kill-after"].includes(args[k]) ? 2 : 1;
        const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(args[k] ?? "");
        k++;
        if (args.length <= k) return 0;
        const timeoutSec = m ? Number(m[1]) * { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : undefined;
        return this.dispatch(args.slice(k), { ...ctx, timeoutSec }, inCond);
      }
      case "nohup":
      case "command":
      case "builtin":
      case "exec":
      case "stdbuf":
      case "unbuffer": {
        let k = 0;
        if (name === "command" && (args[0] === "-v" || args[0] === "-V")) return this.dispatch(["which", ...args.slice(1)], ctx, inCond);
        while (args[k]?.startsWith("-")) k++;
        return args.length > k ? this.dispatch(args.slice(k), ctx, inCond) : 0;
      }
      case "nice":
      case "ionice": {
        let k = 0;
        while (args[k]?.startsWith("-")) k += /^-[nc]$/.test(args[k]) ? 2 : 1;
        return args.length > k ? this.dispatch(args.slice(k), ctx, inCond) : 0;
      }
      case "time": {
        const code = args.length ? await this.dispatch(args, ctx, inCond) : 0;
        ctx.out[2]("\nreal\t0m0.214s\nuser\t0m0.012s\nsys\t0m0.008s\n");
        return code;
      }
      case "env":
      case "printenv": {
        let k = 0;
        const extra = {};
        while (k < args.length) {
          if (args[k] === "-i" || args[k] === "-") k++;
          else if (args[k] === "-u") k += 2;
          else if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(args[k])) {
            const eq = args[k].indexOf("=");
            extra[args[k].slice(0, eq)] = args[k].slice(eq + 1);
            k++;
          } else break;
        }
        if (name === "printenv" || k >= args.length) {
          const env = { ...ctx.st.env, ...extra };
          if (name === "printenv" && args.length) {
            const v = env[args[0]];
            if (v === undefined) return 1;
            ctx.out[1](v + "\n");
            return 0;
          }
          ctx.out[1](Object.entries(env).map(([a, b]) => `${a}=${b}\n`).join(""));
          return 0;
        }
        return this.dispatch(args.slice(k), { ...ctx, st: { ...ctx.st, env: { ...ctx.st.env, ...extra } } }, inCond);
      }
      case "bash":
      case "sh":
      case "dash":
        return this.runShell(args, ctx);
      case "su":
        return this.runSu(args, ctx);
      case "eval":
        return this.run(args.join(" "), ctx);
      case "source":
      case ".": {
        const res = sys.fs.read(sys.abs(args[0] ?? "", ctx), ctx);
        if (res.error) {
          ctx.out[2](`bash: ${args[0]}: ${res.error}\n`);
          return 1;
        }
        return this.run(res.text, ctx);
      }
      case "xargs":
        return this.runXargs(args, ctx);
      case "watch":
        ctx.out[2]("Error opening terminal: unknown.\n");
        return 1;
      default:
        break;
    }
    if (name.startsWith("./")) {
      const res = sys.fs.read(sys.abs(name, ctx), ctx);
      if (res.error) {
        ctx.out[2](`bash: ${name}: ${res.error}\n`);
        return 127;
      }
      return this.run(res.text, { ...ctx, st: { ...cloneSt(ctx.st), positional: args } });
    }
    const builtin = BUILTINS[name];
    if (builtin) return builtin.call(this, args, ctx);
    const cmd = sys.lookup(name, ctx);
    if (!cmd) {
      ctx.out[2](`bash: line 1: ${name}: command not found\n`);
      return 127;
    }
    const io = this.makeIO(ctx, name);
    try {
      const code = await cmd(args, io);
      return code ?? 0;
    } catch (e) {
      if (e instanceof ExitSignal || e instanceof LoopSignal) throw e;
      if (e && e.userMessage !== undefined) {
        io.err(e.userMessage);
        return e.code ?? 1;
      }
      throw e;
    }
  }

  makeIO(ctx, name) {
    const sys = this.sys;
    return {
      name,
      ctx,
      sys,
      shell: this,
      user: ctx.user,
      root: ctx.user === "root",
      env: ctx.st.env,
      cwd: ctx.st.cwd,
      out: (s) => ctx.out[1](s),
      err: (s) => ctx.out[2](s),
      stdin: () => ctx.stdin.readAll(),
      readLine: () => ctx.stdin.readLine(),
      abs: (p) => sys.abs(p, ctx),
      run: (argv) => this.dispatch(argv, ctx),
      runScript: (src) => this.run(src, { ...ctx, st: cloneSt(ctx.st) }),
      capture: async (src, input = "") => {
        let buf = "";
        const code = await this.run(src, { ...ctx, st: cloneSt(ctx.st), stdin: new Stdin(input), out: { 1: (s) => (buf += s), 2: ctx.out[2] } });
        return { code, out: buf };
      },
      pipeTo: (src, input) => this.run(src, { ...ctx, st: cloneSt(ctx.st), stdin: new Stdin(input) }),
    };
  }

  async runSudo(args, ctx, inCond) {
    let k = 0;
    let user = "root";
    let login = false;
    while (k < args.length && args[k].startsWith("-")) {
      const a = args[k];
      if (a === "--") {
        k++;
        break;
      }
      if (["-u", "-g", "-C", "-p", "-h", "-U", "-r", "-t", "-D"].includes(a)) {
        if (a === "-u") user = args[k + 1];
        k += 2;
        continue;
      }
      if (a.startsWith("--user=")) user = a.slice(7);
      else if (/^-u.+/.test(a)) user = a.slice(2);
      else if (a.includes("i") || a.includes("s")) login = true;
      k++;
    }
    const rest = args.slice(k);
    const c2 = { ...ctx, user };
    if (!rest.length) {
      if (!login) {
        ctx.out[2]("usage: sudo -h | -K | -k | -V\n");
        return 1;
      }
      return this.run(await ctx.stdin.readAll(), { ...c2, st: cloneSt(ctx.st) });
    }
    return this.dispatch(rest, c2, inCond);
  }

  async runShell(args, ctx) {
    let script = null;
    let positional = [];
    const opts = {};
    let k = 0;
    while (k < args.length) {
      const a = args[k];
      if (a === "-o" || a === "+o") {
        if (args[k + 1] === "pipefail") opts.pipefail = true;
        if (args[k + 1] === "errexit") opts.errexit = true;
        if (args[k + 1] === "nounset") opts.nounset = true;
        k += 2;
        continue;
      }
      if (a.startsWith("--")) {
        k++;
        continue;
      }
      if (a.startsWith("-") && a.length > 1) {
        let takeScript = false;
        let takeOpt = false;
        for (const ch of a.slice(1)) {
          if (ch === "e") opts.errexit = true;
          else if (ch === "u") opts.nounset = true;
          else if (ch === "c") takeScript = true;
          else if (ch === "o") takeOpt = true;
        }
        k++;
        if (takeOpt) {
          if (args[k] === "pipefail") opts.pipefail = true;
          k++;
        }
        if (takeScript) {
          script = args[k] ?? "";
          positional = args.slice(k + 2);
          break;
        }
        continue;
      }
      const res = this.sys.fs.read(this.sys.abs(a, ctx), ctx);
      if (res.error) {
        ctx.out[2](`bash: ${a}: ${res.error}\n`);
        return 127;
      }
      script = res.text;
      positional = args.slice(k + 1);
      break;
    }
    if (script === null) script = await ctx.stdin.readAll();
    const st = cloneSt(ctx.st);
    Object.assign(st.opts, opts);
    st.positional = positional;
    return this.run(script, { ...ctx, st });
  }

  async runSu(args, ctx) {
    let user = "root";
    let script = null;
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (a === "-c" || a === "--command") script = args[++k];
      else if (a.startsWith("--command=")) script = a.slice(10);
      else if (a === "-" || a === "-l" || a === "--login" || a === "-m" || a === "-p") continue;
      else if (a === "-s" || a === "--shell") k++;
      else if (!a.startsWith("-")) user = a;
    }
    if (ctx.user !== "root") {
      ctx.out[2]("su: Authentication failure\n");
      return 1;
    }
    if (script === null) script = await ctx.stdin.readAll();
    return this.run(script, { ...ctx, user, st: cloneSt(ctx.st) });
  }

  async runXargs(args, ctx) {
    let k = 0;
    let repl = null;
    let perCall = Infinity;
    let noEmpty = false;
    let delim = null;
    while (k < args.length && args[k].startsWith("-")) {
      const a = args[k];
      if (a === "-I") {
        repl = args[k + 1];
        k += 2;
      } else if (a.startsWith("-I")) {
        repl = a.slice(2);
        k++;
      } else if (a === "-n") {
        perCall = Number(args[k + 1]);
        k += 2;
      } else if (a === "-d") {
        delim = args[k + 1];
        k += 2;
      } else if (a === "-0") {
        delim = "\0";
        k++;
      } else {
        if (a === "-r" || a === "--no-run-if-empty") noEmpty = true;
        if (a === "-P" || a === "-L" || a === "-s") k++;
        k++;
      }
    }
    const cmd = args.slice(k).length ? args.slice(k) : ["echo"];
    const text = await ctx.stdin.readAll();
    let items;
    if (repl !== null || delim === "\\n" || delim === "\n") items = text.split("\n").filter((l) => l.trim());
    else if (delim !== null) items = text.split(delim).filter(Boolean);
    else items = text.split(/\s+/).filter(Boolean);
    if (!items.length && (noEmpty || repl !== null)) return 0;
    let code = 0;
    if (repl !== null) {
      for (const it of items) {
        const c = await this.dispatch(cmd.map((a) => a.split(repl).join(it)), ctx);
        if (c) code = 123;
      }
      return code;
    }
    for (let s = 0; s < Math.max(items.length, 1); s += perCall === Infinity ? Math.max(items.length, 1) : perCall) {
      const batch = items.slice(s, perCall === Infinity ? undefined : s + perCall);
      const c = await this.dispatch([...cmd, ...batch], ctx);
      if (c) code = 123;
    }
    return code;
  }
}

const BUILTINS = {
  cd(args, ctx) {
    const target = args[0] === undefined || args[0] === "~" ? ctx.st.env.HOME || "/home/ops" : args[0] === "-" ? ctx.st.env.OLDPWD || ctx.st.cwd : args[0];
    const path = this.sys.abs(target, ctx);
    const st = this.sys.fs.stat(path);
    if (!st) {
      ctx.out[2](`bash: cd: ${target}: No such file or directory\n`);
      return 1;
    }
    if (st.type !== "dir") {
      ctx.out[2](`bash: cd: ${target}: Not a directory\n`);
      return 1;
    }
    const denied = this.sys.fs.readError(path, ctx);
    if (denied) {
      ctx.out[2](`bash: cd: ${target}: ${denied}\n`);
      return 1;
    }
    ctx.st.env.OLDPWD = ctx.st.cwd;
    ctx.st.cwd = path;
    return 0;
  },
  pwd(args, ctx) {
    ctx.out[1](ctx.st.cwd + "\n");
    return 0;
  },
  export(args, ctx) {
    for (const a of args) {
      if (a.startsWith("-")) continue;
      const eq = a.indexOf("=");
      if (eq > 0) ctx.st.env[a.slice(0, eq)] = a.slice(eq + 1);
    }
    return 0;
  },
  local(args, ctx) {
    return BUILTINS.export.call(this, args, ctx);
  },
  declare(args, ctx) {
    return BUILTINS.export.call(this, args, ctx);
  },
  readonly(args, ctx) {
    return BUILTINS.export.call(this, args, ctx);
  },
  unset(args, ctx) {
    for (const a of args) if (!a.startsWith("-")) delete ctx.st.env[a];
    return 0;
  },
  set(args, ctx) {
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      const on = a.startsWith("-");
      if (a === "-o" || a === "+o") {
        const o = args[++k];
        if (o === "pipefail") ctx.st.opts.pipefail = on;
        if (o === "errexit") ctx.st.opts.errexit = on;
        if (o === "nounset") ctx.st.opts.nounset = on;
        continue;
      }
      if (/^[-+][a-zA-Z]+$/.test(a)) {
        if (a.includes("e")) ctx.st.opts.errexit = on;
        if (a.includes("u")) ctx.st.opts.nounset = on;
        if (a.includes("o") && args[k + 1] === "pipefail") {
          ctx.st.opts.pipefail = on;
          k++;
        }
        continue;
      }
      if (a === "--") {
        ctx.st.positional = args.slice(k + 1);
        break;
      }
    }
    return 0;
  },
  shopt: () => 0,
  trap: () => 0,
  alias: () => 0,
  unalias: () => 0,
  hash: () => 0,
  wait: () => 0,
  umask: () => 0,
  ulimit: () => 0,
  history: () => 0,
  true: () => 0,
  false: () => 1,
  ":": () => 0,
  exit(args, ctx) {
    throw new ExitSignal(args.length ? Number(args[0]) & 255 : ctx.st.last);
  },
  return(args, ctx) {
    throw new ExitSignal(args.length ? Number(args[0]) & 255 : ctx.st.last);
  },
  break() {
    throw new LoopSignal("break");
  },
  continue() {
    throw new LoopSignal("continue");
  },
  shift(args, ctx) {
    ctx.st.positional = ctx.st.positional.slice(Number(args[0] ?? 1));
    return 0;
  },
  let(args, ctx) {
    let v = 0;
    for (const a of args) v = this.arith(a, ctx);
    return v ? 0 : 1;
  },
  async read(args, ctx) {
    const names = [];
    let prompt = "";
    for (let k = 0; k < args.length; k++) {
      if (args[k] === "-p") prompt = args[++k];
      else if (["-t", "-n", "-d", "-u", "-N"].includes(args[k])) k++;
      else if (!args[k].startsWith("-")) names.push(args[k]);
    }
    if (prompt) ctx.out[2](prompt);
    const line = await ctx.stdin.readLine();
    if (line === null) return 1;
    const vars = names.length ? names : ["REPLY"];
    const parts = line.trim().split(/\s+/);
    vars.forEach((v, idx) => {
      ctx.st.env[v] = idx === vars.length - 1 ? parts.slice(idx).join(" ") : parts[idx] ?? "";
    });
    return 0;
  },
  test(args, ctx) {
    try {
      return this.evalTest(args, ctx, false) ? 0 : 1;
    } catch (e) {
      if (!(e instanceof ShellError)) throw e;
      ctx.out[2](e.userMessage);
      return 2;
    }
  },
  "["(args, ctx) {
    if (args[args.length - 1] !== "]") {
      ctx.out[2]("bash: [: missing `]'\n");
      return 2;
    }
    return BUILTINS.test.call(this, args.slice(0, -1), ctx);
  },
  type(args, ctx) {
    return this.dispatch(["which", ...args], ctx);
  },
};
