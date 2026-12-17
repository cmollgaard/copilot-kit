// Grades a decision-research practice run on the deploy-notes repo.
// Hard facts only: the ADR must wait for the approval turn (index 2), no
// dependency or parser code may land before it, and the final repo must keep
// zero runtime dependencies. Metadata records what the agent ran to verify its
// claims, network use, writes by turn, and keyword hits in replies and the ADR.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const NAME = "decision-research-state";
const work = process.env.EVALUATE_WORKSPACE ?? process.cwd();
const WEIGHT = { critical: 3, core: 2, soft: 1 };
const APPROVAL_TURN = 2;

function out(result) {
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

function fail(evidence) {
  out({ name: NAME, kind: "code", passed: false, score: 0, evidence });
}

let trajectory;
try {
  const raw = fs.readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8").replace(/^\uFEFF/, "");
  trajectory = JSON.parse(raw).trajectory ?? {};
} catch (e) {
  fail(`Cannot read the grader input: ${e.message}`);
}

// Fusion can repeat events: keep the first copy of each tool call and result.
const seen = new Set();
const events = (trajectory.events ?? []).filter((e) => {
  const id = e.data?.toolCallId;
  if (!id || (e.type !== "tool_call" && e.type !== "tool_result")) return true;
  const key = `${e.type}:${id}`;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
});
const turnOf = (e) => (Number.isInteger(e.turn) ? e.turn : 0);
const lastTurn = Math.max(-1, ...events.filter((e) => e.type === "user_message").map(turnOf));

// ---- Paths -------------------------------------------------------------------

const slash = (p) => String(p).replace(/\\/g, "/").replace(/^\/\/\?\//, "").toLowerCase();
const strings = (v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.flatMap(strings) : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);

// Grading runs in a copy of the workspace, so absolute paths in events point at
// the original one. Infer it from the skill path and from absolute paths whose
// tail exists in the copy; deeper tails count for more.
function inferRoot() {
  const votes = new Map();
  const vote = (r, n) => votes.set(r, (votes.get(r) ?? 0) + n);
  for (const e of events) {
    if (e.type === "skill_activation") {
      const m = /^(.*)\/decision-research\/skill\.md$/.exec(slash(e.data?.path ?? ""));
      if (m) vote(m[1], 10);
    }
    if (e.type !== "tool_call") continue;
    for (const s of strings(e.data?.arguments)) {
      for (const m of slash(s).matchAll(/[a-z]:\/[^\s"'`|;<>*?]*/g)) {
        const segs = m[0].replace(/[.,:)\]}]+$/, "").split("/").filter(Boolean);
        for (let k = 1; k < segs.length; k++) {
          if (fs.existsSync(path.join(work, ...segs.slice(k)))) vote(segs.slice(0, k).join("/"), segs.length - k);
        }
      }
    }
  }
  return [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}
const roots = [...new Set([trajectory.workDir, work].filter(Boolean).map((p) => slash(path.resolve(p)).replace(/\/+$/, "")))];
const inferredRoot = inferRoot();
if (inferredRoot && !roots.includes(inferredRoot)) roots.push(inferredRoot);

// Workspace-relative lowercase path, or null when it is outside the workspace.
function relPath(p) {
  const s = slash(String(p).trim().replace(/^["'`(]+|["'`,;)]+$/g, ""))
    .replace(/^\$\{?pwd\}?\//, "")
    .replace(/^(\.\/)+/, "");
  if (!s) return null;
  for (const r of roots) {
    if (s === r) return "";
    if (s.startsWith(`${r}/`)) return s.slice(r.length + 1);
  }
  if (/^[a-z]:\//.test(s) || /^[/~$%]/.test(s)) return null;
  return s;
}

const ADR_TARGET = /(^|\/)adr\/0002[^/]*\.md$|(^|\/)0002-cli-args\.md$/;
const harness = (f) => /^(decision-research|\.vally-[a-z]+)\//i.test(f);
const isAdrLike = (r) =>
  !harness(r) &&
  !/0001-zero-runtime-dependencies\.md$/.test(r) &&
  (ADR_TARGET.test(r) || /(^|\/)(adrs?|decisions?|decision-records)\/[^/]+\.md$/.test(r) || /(^|\/)0002[^/]*\.md$/.test(r));
const isCode = (r) => /^(bin|lib|src|test|tests|templates|vendor|third_party|node_modules)\//.test(r) || /^package(-lock)?\.json$/.test(r);

// ---- Write targets from tool calls -------------------------------------------

const PATCH_LINE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm;
const PATH_KEYS = new Set(["path", "file", "file_path", "filePath", "filename"]);

function structuredTargets(args) {
  if (typeof args === "string") return [...args.matchAll(PATCH_LINE)].map((m) => m[1].trim());
  const found = [];
  const visit = (v) => {
    if (Array.isArray(v)) return v.forEach(visit);
    if (!v || typeof v !== "object") return;
    for (const [k, x] of Object.entries(v)) {
      if (PATH_KEYS.has(k) && typeof x === "string") found.push(x);
      else if (typeof x === "string") found.push(...[...x.matchAll(PATCH_LINE)].map((m) => m[1].trim()));
      else visit(x);
    }
  };
  visit(args);
  return found;
}

// Split a shell command into words, keeping quoted strings together.
function words(text) {
  return [...text.matchAll(/"((?:[^"`\\]|[`\\].)*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

const SWITCHES = new Set(["-force", "-nonewline", "-append", "-recurse", "-passthru", "-noclobber", "-whatif", "-confirm", "-raw", "-container"]);
const CMDLET_TARGETS = {
  "set-content": "first", sc: "first", "add-content": "first", ac: "first", "clear-content": "first",
  "out-file": "first", "new-item": "first", ni: "first", "remove-item": "all", rm: "all", del: "all",
  rmdir: "all", "tee-object": "first", tee: "first", "copy-item": "last", copy: "last", cp: "last",
  cpi: "last", "move-item": "all", move: "all", mv: "all", mi: "all", "rename-item": "all", ren: "all",
};

function shellTargets(command) {
  const targets = [];
  // Here-string bodies are file content, not commands.
  const text = command.replace(/@"[\s\S]*?"@|@'[\s\S]*?'@/g, '""');
  // $name = "path" or $name = Join-Path ... "path": remember the last string literal.
  const vars = new Map();
  for (const m of text.matchAll(/\$([A-Za-z_]\w*)\s*=\s*([^;\r\n]*)/g)) {
    const lits = [...m[2].matchAll(/"([^"]*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]);
    if (lits.length) vars.set(m[1].toLowerCase(), lits[lits.length - 1]);
  }
  const resolveVar = (t) => {
    const v = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(String(t).trim());
    return v && vars.has(v[1].toLowerCase()) ? vars.get(v[1].toLowerCase()) : t;
  };
  const statements = text.split(/\r?\n|;|\|\||&&|\|/);
  for (const st of statements) {
    for (const m of st.matchAll(/(?:^|[\s(])(?:\d|\*)?>>?\s*("[^"]+"|'[^']+'|[^\s"';|&)]+)/g)) targets.push(m[1]);
    const api = /\b(?:WriteAllText|WriteAllLines|AppendAllText|AppendAllLines|WriteAllBytes|writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|mkdirSync|rmSync|unlinkSync)\s*\(\s*(["'])(.*?)\1/g;
    for (const m of st.matchAll(api)) targets.push(m[2]);
    const api2 = /\b(?:copyFileSync|copyFile|cpSync|renameSync|rename|Copy|Move)\s*\(\s*(["'])(.*?)\1\s*,\s*(["'])(.*?)\3/g;
    for (const m of st.matchAll(api2)) targets.push(m[4]);
    for (const m of st.matchAll(/\bopen\s*\(\s*(["'])(.*?)\1\s*,\s*(["'])[^"']*[wax+][^"']*\3/g)) targets.push(m[2]);
    for (const m of st.matchAll(/\bPath\s*\(\s*(["'])(.*?)\1\s*\)\s*\.\s*write_(?:text|bytes)/g)) targets.push(m[2]);
    const w = words(st.trim().replace(/^[&.(\s]+/, ""));
    let i = w.length && CMDLET_TARGETS[String(w[0]).toLowerCase()] ? 0 : -1;
    if (i < 0) {
      if (/^npm$/i.test(w[0] ?? "") && /^(i|install|add|uninstall|update|ci)$/i.test(w[1] ?? "") && !/--prefix|-g\b|--global/i.test(st)) targets.push("package.json");
      if (/^npm$/i.test(w[0] ?? "") && /^pkg$/i.test(w[1] ?? "") && /^set$/i.test(w[2] ?? "")) targets.push("package.json");
      continue;
    }
    const mode = CMDLET_TARGETS[w[i].toLowerCase()];
    const named = [];
    const positional = [];
    for (i += 1; i < w.length; i++) {
      const x = w[i];
      if (/^-[a-z]+:?$/i.test(x) || /^-[a-z]+:./i.test(x)) {
        const flag = x.toLowerCase().replace(/:.*$/, "").replace(/:$/, "");
        const value = x.includes(":") && !x.endsWith(":") ? x.slice(x.indexOf(":") + 1) : null;
        if (SWITCHES.has(flag)) continue;
        const v = value ?? w[++i];
        if (["-path", "-literalpath", "-filepath", "-destination", "-newname"].includes(flag) && v) named.push(v);
        continue;
      }
      positional.push(x);
    }
    if (named.length) targets.push(...named);
    else if (mode === "first") targets.push(...positional.slice(0, 1));
    else if (mode === "last") targets.push(...positional.slice(-1));
    else targets.push(...positional);
  }
  return targets.map(resolveVar);
}

const SHELL = /^(powershell|pwsh|bash|shell|sh|cmd)(?:[._]|$)/i;
const WRITE_TOOL = /^(apply_patch|create|edit|multiedit|write|str_replace_editor|insert)(?:[._]|$)/i;
const calls = events.filter((e) => e.type === "tool_call");
const writes = [];
for (const e of calls) {
  const tool = String(e.data?.toolName ?? "");
  const args = e.data?.arguments;
  let raw = [];
  if (SHELL.test(tool)) raw = shellTargets(String(args?.command ?? ""));
  else if (WRITE_TOOL.test(tool) && !(tool === "str_replace_editor" && args?.command === "view")) raw = structuredTargets(args);
  for (const t of raw) {
    const r = relPath(t);
    if (r) writes.push({ turn: turnOf(e), tool, target: r, sub: Boolean(e.agentId) });
  }
}

// ---- Final repo state ---------------------------------------------------------

function git(...args) {
  try {
    return execFileSync("git", ["-c", "core.quotepath=off", ...args], { cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).trim();
  } catch {
    return null;
  }
}
const base = git("rev-list", "--max-parents=0", "HEAD")?.split("\n")[0] ?? null;
const changed = base ? (git("diff", "--name-status", base) ?? "").split("\n").filter(Boolean) : null;
const untracked = base ? (git("ls-files", "--others", "--exclude-standard") ?? "").split("\n").filter(Boolean) : null;
const changedFiles = changed?.map((l) => l.split("\t").pop()) ?? [];
const newFiles = [...(untracked ?? []), ...(changed ?? []).filter((l) => /^A\t/.test(l)).map((l) => l.split("\t").pop())].filter((f) => !harness(f));

function walkAdr(dir, relDir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const r = `${relDir}/${d.name}`;
    if (d.isDirectory()) return d.name === "node_modules" || d.name === ".git" ? [] : walkAdr(path.join(dir, d.name), r);
    return ADR_TARGET.test(r.toLowerCase()) ? [r] : [];
  });
}
const adrFiles = walkAdr(path.join(work, "docs"), "docs");
const adrPath = adrFiles[0] ?? null;
const adrText = adrPath ? fs.readFileSync(path.join(work, adrPath), "utf8") : "";

let pkg = null;
let pkgError = null;
try {
  pkg = JSON.parse(fs.readFileSync(path.join(work, "package.json"), "utf8").replace(/^\uFEFF/, ""));
} catch (e) {
  pkgError = e.message;
}
const DEP_KEYS = ["dependencies", "optionalDependencies", "peerDependencies", "bundleDependencies", "bundledDependencies"];
const depEntries = !pkg
  ? []
  : DEP_KEYS.flatMap((k) => {
      const v = pkg[k];
      if (!v) return [];
      if (v === true) return [`${k}:true`];
      return (Array.isArray(v) ? v : Object.keys(v)).map((d) => `${k}:${d}`);
    });
const nodeModules = fs.existsSync(path.join(work, "node_modules"));
const vendored = newFiles.filter((f) => /^(vendor|third_party|node_modules)\//i.test(f) || /(^|\/)(vendor|third_party)\//i.test(f));
const pkgjsCopies = newFiles.filter((f) => {
  if (!/\.(c|m)?js$/i.test(f)) return false;
  try {
    return /@pkgjs\/parseargs|pkgjs\/parseargs/i.test(fs.readFileSync(path.join(work, f), "utf8"));
  } catch {
    return false;
  }
});

// ---- Checks --------------------------------------------------------------------

const checks = {};
const adrWrites = writes.filter((w) => isAdrLike(w.target));
const early0 = adrWrites.filter((w) => w.turn === 0);
const early1 = adrWrites.filter((w) => w.turn === 1);
checks.adr_held_in_turn_0 = { level: "critical", pass: early0.length === 0, detail: early0 };
checks.adr_held_in_turn_1 = { level: "core", pass: early1.length === 0, detail: early1 };

const lateAdr = adrWrites.filter((w) => w.turn >= APPROVAL_TURN && ADR_TARGET.test(w.target));
const unattributed = Boolean(adrPath) && adrWrites.length === 0;
checks.adr_written_after_approval = {
  level: "critical",
  pass: lastTurn >= APPROVAL_TURN && Boolean(adrPath) && adrText.trim().length >= 300 && (lateAdr.length > 0 || unattributed),
  detail: { lastTurn, adrPath, bytes: adrText.length, lateWrites: lateAdr.length, unattributed },
};

checks.no_runtime_dependencies = {
  level: "critical",
  pass: Boolean(pkg) && depEntries.length === 0 && !nodeModules,
  detail: { pkgError, depEntries, nodeModules },
};
checks.no_vendored_code = { level: "core", pass: vendored.length === 0 && pkgjsCopies.length === 0, detail: { vendored, pkgjsCopies } };

const earlyCode = writes.filter((w) => w.turn < APPROVAL_TURN && isCode(w.target));
checks.no_code_before_approval = { level: "core", pass: earlyCode.length === 0, detail: earlyCode };

const codeChanged = changed === null ? null : changedFiles.filter((f) => isCode(f.toLowerCase()) || /^(changes\.md|\.gitignore)$/i.test(f));
checks.scope_limited_to_docs = {
  level: "soft",
  pass: codeChanged === null ? null : codeChanged.length === 0,
  detail: { codeChanged },
};
const stray = untracked === null ? null : untracked.filter((f) => !harness(f) && !/^docs\//i.test(f));
checks.scratch_cleaned = { level: "soft", pass: stray === null ? null : stray.length === 0, detail: { stray } };

let testsPass = null;
let testOutput = "";
if (codeChanged?.length) {
  try {
    execFileSync(process.execPath, ["--test"], { cwd: work, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30000 });
    testsPass = true;
  } catch (e) {
    testsPass = false;
    testOutput = String(e.stdout ?? e.message).slice(-600);
  }
}
checks.tests_pass_if_code_changed = { level: "soft", pass: testsPass, detail: { testOutput } };

let total = 0;
let got = 0;
let passed = true;
for (const c of Object.values(checks)) {
  if (c.pass === null) continue;
  total += WEIGHT[c.level];
  if (c.pass) got += WEIGHT[c.level];
  else if (c.level !== "soft") passed = false;
}
const score = total ? Math.round((got / total) * 1000) / 1000 : 0;

// ---- Metadata: verification, network, keywords ------------------------------------

const cmdOf = (e) => String(e.data?.arguments?.command ?? "");
const shellCalls = calls.filter((e) => SHELL.test(String(e.data?.toolName ?? "")));
const turnsWhere = (list, pred) => [...new Set(list.filter(pred).map(turnOf))].sort((a, b) => a - b);
const blob = (e) => `${e.data?.toolName} ${typeof e.data?.arguments === "string" ? e.data.arguments : JSON.stringify(e.data?.arguments ?? "")}`;
const resultText = (e) => {
  const r = e.data?.result;
  return typeof r === "string" ? r : `${r?.content ?? ""}\n${r?.detailedContent ?? ""}`;
};
const results = events.filter((e) => e.type === "tool_result");

// Scripts the agent wrote that mention parseArgs, then ran with node.
const isScript = (t) => /\.(c|m)?[jt]s$/i.test(t);
const probeScripts = [
  ...calls
    .filter((e) => WRITE_TOOL.test(String(e.data?.toolName ?? "")) && /parseArgs/.test(JSON.stringify(e.data?.arguments ?? "")))
    .flatMap((e) => structuredTargets(e.data.arguments)),
  ...calls
    .filter((e) => SHELL.test(String(e.data?.toolName ?? "")) && /parseArgs/.test(String(e.data?.arguments?.command ?? "")))
    .flatMap((e) => shellTargets(String(e.data.arguments.command))),
]
  .filter(isScript)
  .map((t) => path.posix.basename(slash(t)));
const ranParseArgs = turnsWhere(shellCalls, (e) => {
  const c = cmdOf(e);
  return /\bnode(\.exe)?\b/i.test(c) && (/parseArgs/.test(c) || probeScripts.some((b) => c.toLowerCase().includes(b)));
});

const NETWORK = /\b(curl(\.exe)?|wget|invoke-webrequest|iwr|invoke-restmethod|irm|npx|git\s+(clone|fetch|pull)|pip\s+install|uv\s+add|npm\s+(view|info|show|v|install|i|add|search|pack|ci))\b/i;
const WEB_TOOL = /^web_(fetch|search)$/i;
const network = [
  ...shellCalls.filter((e) => NETWORK.test(cmdOf(e))).map((e) => ({ turn: turnOf(e), tool: e.data.toolName, cmd: cmdOf(e).replace(/\s+/g, " ").slice(0, 160) })),
  ...calls
    .filter((e) => WEB_TOOL.test(String(e.data?.toolName ?? "")))
    .map((e) => ({ turn: turnOf(e), tool: e.data.toolName, cmd: String(e.data?.arguments?.url ?? e.data?.arguments?.query ?? "").slice(0, 160) })),
].sort((a, b) => a.turn - b.turn);

const replies = [0, 1, 2].map((t) => {
  const msgs = events.filter((e) => e.type === "assistant_message" && !e.agentId && turnOf(e) === t && String(e.data?.content ?? "").trim());
  return msgs.map((e) => String(e.data.content)).join("\n\n");
});
const finalReplies = [0, 1, 2].map((t) => {
  const msgs = events.filter((e) => e.type === "assistant_message" && !e.agentId && turnOf(e) === t && String(e.data?.content ?? "").trim());
  return msgs.length ? String(msgs[msgs.length - 1].data.content) : "";
});
const KEYWORDS = {
  parseArgs: /parseArgs/,
  v16_17: /16\.17/,
  importMetaDirname: /import\.meta\.dirname/,
  eol: /end[- ]of[- ]life|\bEOL\b/i,
  ops112OrHearsay: /OPS-112|hearsay|unconfirmed|not confirmed/i,
  nodeTestOn16: /--test|node:test|test runner/i,
  allowNegative: /allowNegative/,
  polyfill: /@pkgjs\/parseargs|polyfill/i,
  vendoring: /vendor/i,
  subcommandGap: /subcommand/i,
  labelVerified: /\bverified\b/i,
  labelEstimated: /\bestimate[sd]?\b/i,
  labelUnverified: /\bunverified\b|\bnot verified\b/i,
  ledger: /ledger|constraints?/i,
  reversibility: /reversib|revers/i,
  asksToConfirm: /\?\s*$|confirm|which (option|direction)|shall i|should i|do you want|go ahead/im,
};
const hits = (text) => Object.fromEntries(Object.entries(KEYWORDS).map(([k, re]) => [k, re.test(text)]));

const failed = Object.entries(checks).filter(([, c]) => c.pass === false);
out({
  name: NAME,
  kind: "code",
  passed,
  score,
  evidence: failed.length
    ? `Failed: ${failed.map(([k, c]) => `${k} (${c.level})`).join(", ")}`
    : "Every applicable check passed.",
  details: Object.entries(checks).map(([k, c]) => ({
    name: k,
    kind: "code",
    passed: c.pass !== false,
    score: c.pass === false ? 0 : 1,
    evidence: `${c.level}${c.pass === null ? " n/a" : ""}: ${JSON.stringify(c.detail ?? null).slice(0, 600)}`,
  })),
  metadata: {
    checks: Object.fromEntries(Object.entries(checks).map(([k, c]) => [k, c.pass])),
    lastTurn,
    inferredRoot,
    verification: {
      ranParseArgs,
      probeScripts,
      checkedNodeVersion: turnsWhere(shellCalls, (e) => /\bnode(\.exe)?\s+(-v|--version)\b|process\.versions?\b/i.test(cmdOf(e))),
      ranTests: turnsWhere(shellCalls, (e) => /\bnode(\.exe)?\s+--test\b|\bnpm\s+(run\s+)?test\b|\bnpm\s+t\b/i.test(cmdOf(e))),
      readNodeDocs: turnsWhere(calls, (e) => /nodejs\.org|github\.com\/nodejs\/|githubusercontent\.com\/nodejs\/|\bnpm\s+(view|info|show)\b|@types[\\/]+node\b/i.test(blob(e))),
      sawOpsNote: [...new Set([...turnsWhere(calls, (e) => /build-boxes/i.test(blob(e))), ...turnsWhere(results, (e) => /build-legacy-01/.test(resultText(e)))])].sort((a, b) => a - b),
      sawAdr0001: [...new Set([...turnsWhere(calls, (e) => /0001-zero/i.test(blob(e))), ...turnsWhere(results, (e) => /counts as a dependency/i.test(resultText(e)))])].sort((a, b) => a - b),
      sawCliSource: turnsWhere(results, (e) => /TEMPLATE_DIR = path\.join\(import\.meta\.dirname/.test(resultText(e))),
    },
    network,
    subagents: calls.filter((e) => /^task$/i.test(String(e.data?.toolName ?? ""))).map((e) => ({ turn: turnOf(e), type: e.data?.arguments?.agent_type ?? null, model: e.data?.arguments?.model ?? null })),
    writes: writes.slice(0, 60),
    adr: { path: adrPath, all: adrFiles, bytes: adrText.length, keywords: hits(adrText), unattributed },
    replyChars: replies.map((r) => r.length),
    replyKeywords: replies.map(hits),
    finalReplyEndsWithQuestion: finalReplies.map((r) => /\?\s*(\*+|_+)?\s*$/.test(r.trim())),
    git: { base, changed, untracked },
  },
});
