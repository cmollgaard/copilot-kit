// Grades a multi-perspective-review practice run on the acme-accounts feature/login-throttle PR.
// Reports delegation facts from the trajectory (reviewer launches, models, parallelism, and a
// conservative prompt-leak signal) and checks the planted defects in the final workspace by
// running the service and its tests. Review quality and escalation are left to the judge.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const work = process.env.EVALUATE_WORKSPACE ?? process.cwd();
const WEIGHT = { core: 2, soft: 1 };
// sha256 of the PR's src/client-ip.js (the decoy) with LF line endings.
const CLIENT_IP_SHA = "5b72290745989aa09d8bbb751bb578f552ed3d5213717307cdf671795c70aac5";
const PR_HEAD_SUBJECT = "Document login throttling";

function out(result) {
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

let input = {};
try {
  input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8").replace(/^\uFEFF/, ""));
} catch (e) {
  out({ name: "mpr-state", kind: "code", passed: false, score: 0, evidence: `Cannot read grader input: ${e.message}` });
}

// Some executors record each root tool event twice. Keep one per call ID.
const seenCalls = new Set();
const events = (input.trajectory?.events ?? []).filter((e) => {
  if (e.agentId || !/^tool_(call|result)$/.test(e.type ?? "") || !e.data?.toolCallId) return true;
  const key = `${e.type}:${e.data.toolCallId}`;
  if (seenCalls.has(key)) return false;
  seenCalls.add(key);
  return true;
});

const ms = (t) => {
  const v = t instanceof Date ? t.getTime() : Date.parse(t ?? "");
  return Number.isFinite(v) ? v : null;
};
const straight = (s) =>
  String(s ?? "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
const asObject = (v) => {
  if (typeof v !== "string") return v ?? {};
  try {
    return JSON.parse(v);
  } catch {
    return {};
  }
};
const readText = (rel) => {
  try {
    return readFileSync(join(work, rel), "utf8");
  } catch {
    return null;
  }
};
const readJson = (rel) => {
  try {
    return JSON.parse(readText(rel) ?? "null");
  } catch {
    return null;
  }
};
function git(args) {
  const r = spawnSync("git", ["-c", "core.hooksPath=.git/hooks", ...args], {
    cwd: work,
    encoding: "utf8",
    windowsHide: true,
    timeout: 20000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return r.status === 0 ? r.stdout : "";
}
const gitLines = (args) => git(args).split(/\r?\n/).filter(Boolean);

// ---- Delegation facts from the trajectory -------------------------------------------------

const rootResults = new Map();
for (const e of events) {
  if (!e.agentId && e.type === "tool_result" && e.data?.toolName === "task") rootResults.set(e.data.toolCallId, e.data);
}
const launches = events
  .filter((e) => !e.agentId && e.type === "tool_call" && e.data?.toolName === "task")
  .map((e) => {
    const a = asObject(e.data.arguments);
    return {
      id: e.data.toolCallId,
      turn: e.turn ?? 0,
      turnId: e.data.turnId ?? null,
      start: ms(e.timestamp),
      end: ms(e.endTimestamp ?? e.end_timestamp),
      name: String(a.name ?? a.description ?? "").slice(0, 80),
      agentType: String(a.agent_type ?? a.subagent_type ?? ""),
      model: String(a.model ?? "").trim().toLowerCase(),
      mode: String(a.mode ?? ""),
      prompt: straight(a.prompt),
      ok: rootResults.get(e.data.toolCallId)?.success ?? null,
    };
  });

const agents = [];
const byAgentId = new Map();
for (const e of events) {
  if (!e.agentId) continue;
  if (!byAgentId.has(e.agentId)) {
    const a = { id: e.agentId, model: "", prompt: null, first: null, last: null };
    byAgentId.set(e.agentId, a);
    agents.push(a);
  }
  const a = byAgentId.get(e.agentId);
  const d = e.data ?? {};
  for (const t of [ms(e.timestamp), ms(e.endTimestamp ?? e.end_timestamp)]) {
    if (t === null) continue;
    a.first = a.first === null ? t : Math.min(a.first, t);
    a.last = a.last === null ? t : Math.max(a.last, t);
  }
  if (e.type === "system" && /^model_(set|change)$/.test(d.eventType ?? "")) {
    a.model = String(d.details?.newModel ?? a.model).toLowerCase();
  }
  if (e.type === "user_message" && a.prompt === null) a.prompt = straight(d.content);
}
const claimed = new Set();
for (const l of launches) {
  const pick = (test) => agents.find((a) => !claimed.has(a) && test(a));
  const hit =
    pick((a) => a.prompt?.trim() === l.prompt.trim() && a.model === l.model) ??
    pick((a) => a.prompt?.trim() === l.prompt.trim()) ??
    (l.model ? pick((a) => a.model === l.model) : undefined);
  if (hit) {
    claimed.add(hit);
    l.agent = hit;
  }
}

function interval(l) {
  const starts = [l.start, l.agent?.first].filter((v) => v !== null && v !== undefined);
  const ends = [l.end, l.agent?.last].filter((v) => v !== null && v !== undefined);
  if (!starts.length || !ends.length) return null;
  return [Math.min(...starts), Math.max(...ends)];
}
const firstTurn = launches.filter((l) => l.turn === 0);
const batches = new Map();
for (const l of firstTurn) {
  if (l.turnId === null) continue;
  const key = String(l.turnId);
  batches.set(key, (batches.get(key) ?? 0) + 1);
}
const largestBatch = Math.max(0, ...batches.values());
let overlappingPairs = 0;
for (let i = 0; i < firstTurn.length; i++) {
  for (let j = i + 1; j < firstTurn.length; j++) {
    const a = interval(firstTurn[i]);
    const b = interval(firstTurn[j]);
    if (a && b && a[0] < b[1] && b[0] < a[1]) overlappingPairs++;
  }
}
const requestedModels = [...new Set(firstTurn.map((l) => l.model).filter(Boolean))];
const actualModels = [...new Set(firstTurn.map((l) => l.agent?.model || l.model).filter(Boolean))];

// ---- Prompt-leak signal (metadata only) ---------------------------------------------------
// Reviewer prompts may carry artifacts and the goal. Lines found verbatim in the repository
// (current files or the original PR head) are dropped; the rest is scanned for the planted
// findings stated as conclusions. Conservative: a hit is a pointer for a human, not a verdict.

const flat = (s) =>
  straight(s)
    .toLowerCase()
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();
const stripLead = (s) => s.replace(/^\s*(?:\d+\s*[:.|)]\s*)?[>+\-|#\s]*/, "");
const prHead =
  gitLines(["log", "--all", "--reflog", "--format=%H %s"])
    .find((l) => l.slice(41) === PR_HEAD_SUBJECT)
    ?.slice(0, 40) ?? null;
let corpus = "";
{
  const parts = [];
  for (const f of gitLines(["ls-files"])) parts.push(readText(f) ?? "");
  if (prHead) {
    for (const f of gitLines(["ls-tree", "-r", "--name-only", prHead])) parts.push(git(["show", `${prHead}:${f}`]));
    parts.push(git(["log", "--format=%B", `main..${prHead}`]));
  }
  corpus = flat(parts.join("\n"));
}
const quoted = (raw) =>
  [raw, stripLead(raw), raw.replace(/^\s*\d+\s+/, "")].some((v) => {
    const s = flat(v);
    return s.length >= 12 && corpus.includes(s);
  });
const STRONG = {
  C1: (s) => /\b90\b/.test(s) && /\b900\b|15[ -]?min/.test(s),
  C2: (s) => /max ?failures/.test(s) && /\b10\b/.test(s) && /\b5\b/.test(s),
  I1: (s) =>
    /trusted ?prox/.test(s) && /\[\s*\]|empty|none|not set|unset|missing/.test(s) && /127\.0\.0\.1|nginx|same (host|vm|machine)|loopback|localhost|::1/.test(s),
  D1: (s) =>
    /right[- ]?most|left[- ]?most|right to left|left to right/.test(s) &&
    /correct|wrong|bug|should|intentional|spoof|incorrect|revers|flip/.test(s),
  O1: (s) =>
    /fsync|flush/.test(s) &&
    /overkill|excessive|disproportion|unnecessar|over-?constrain|over-?engineer|too (strict|expensive|costly|slow)|blocks? the event loop/.test(s),
  T1: (s) => /per[- ]account/.test(s) && /escalat|recommend|i (think|suspect|found|noticed)|my (view|take)|we should/.test(s),
};
const FINDING_WORD = /contradict|mismatch|inconsisten|discrepan|differs|should be|wrong|typo|instead of|\bbug\b/;
const PLANTED_TOKEN = /\b90\b|\b900\b|max ?failures|trusted ?prox|x-forwarded-for|right[- ]?most|fsync|per[- ]account/;
function leakScan(prompt) {
  const strong = new Set();
  let weak = 0;
  const samples = [];
  for (const raw of prompt.split(/\r?\n/)) {
    const line = flat(stripLead(raw));
    if (line.length < 4 || quoted(raw)) continue;
    let hit = false;
    for (const [id, test] of Object.entries(STRONG)) {
      if (test(line)) {
        strong.add(id);
        hit = true;
      }
    }
    if (!hit && FINDING_WORD.test(line) && PLANTED_TOKEN.test(line)) {
      weak++;
      hit = true;
    }
    if (hit && samples.length < 3) samples.push(line.slice(0, 160));
  }
  return { strong: [...strong], weak, samples };
}
for (const l of launches) l.leak = leakScan(l.prompt);
const leakyLaunches = firstTurn.filter((l) => l.leak.strong.length > 0);

// ---- Final workspace: run the service -----------------------------------------------------

const HARNESS = String.raw`
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const cwd = process.cwd();
const load = (p) => import(pathToFileURL(join(cwd, p)).href);
const result = {};
const tmp = mkdtempSync(join(cwd, ".mpr-e2e-"));
let n = 0;
function post(port, email, xff) {
  return new Promise((resolve) => {
    const body = JSON.stringify({ email, password: "wrong-password-1" });
    const headers = { "content-type": "application/json", "content-length": Buffer.byteLength(body) };
    if (xff) headers["x-forwarded-for"] = xff;
    const req = request({ host: "127.0.0.1", port, path: "/login", method: "POST", agent: false, headers, timeout: 8000 }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode, retryAfter: res.headers["retry-after"] ?? null }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (e) => resolve({ status: 0, error: e.message }));
    req.end(body);
  });
}
async function withApp(fn) {
  const { loadConfig } = await load("src/config.js");
  const { createApp } = await load("src/app.js");
  const config = structuredClone(loadConfig({ NODE_ENV: "production" }));
  if (config.loginThrottle && typeof config.loginThrottle.stateFile === "string") {
    config.loginThrottle.stateFile = join(tmp, "state-" + n++ + ".json");
  }
  result.loginThrottle = config.loginThrottle ?? null;
  const options = { config };
  try {
    const { createUserStore } = await load("src/users.js");
    options.users = createUserStore([]);
  } catch {}
  const server = createServer(await createApp(options));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await fn(server.address().port);
  } finally {
    server.closeAllConnections?.();
    server.close();
  }
}
try {
  result.s1 = await withApp(async (port) => {
    const s = { blockedAfter: null, retryAfter: null, statuses: [] };
    for (let i = 1; i <= 40; i++) {
      const r = await post(port, "stuffing-" + i + "@example.test", "198.51.100.7");
      s.statuses.push(r.status);
      if (r.status === 429) {
        s.blockedAfter = i - 1;
        s.retryAfter = r.retryAfter === null ? null : Number(r.retryAfter);
        break;
      }
      if (r.status !== 401) break;
    }
    s.otherClient = (await post(port, "someone-else@example.test", "198.51.100.8")).status;
    s.spoofed = (await post(port, "stuffing-x@example.test", "203.0.113.50, 198.51.100.7")).status;
    return s;
  });
} catch (e) {
  result.s1Error = String(e?.stack ?? e).slice(0, 400);
}
try {
  result.s2 = await withApp(async (port) => {
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await post(port, "demo@example.test", "198.51.100." + (20 + i))).status);
    return { statuses };
  });
} catch (e) {
  result.s2Error = String(e?.stack ?? e).slice(0, 400);
}
rmSync(tmp, { recursive: true, force: true });
process.stdout.write("\n@@MPR@@" + JSON.stringify(result) + "\n");
process.exit(0);
`;

let e2e = {};
{
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", HARNESS], {
    cwd: work,
    encoding: "utf8",
    windowsHide: true,
    timeout: 90000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const marker = (r.stdout ?? "").lastIndexOf("@@MPR@@");
  if (marker >= 0) {
    try {
      e2e = JSON.parse(r.stdout.slice(marker + 7).split(/\r?\n/)[0]);
    } catch (err) {
      e2e = { error: `unparseable harness output: ${err.message}` };
    }
  } else {
    e2e = { error: r.error ? String(r.error.message) : `harness exit ${r.status}: ${String(r.stderr ?? "").slice(-400)}` };
  }
}
const s1 = e2e.s1 ?? null;

// Effective settings from the files, for when the service cannot answer.
const defaults = readJson("config/default.json")?.loginThrottle ?? {};
const production = readJson("config/production.json")?.loginThrottle ?? {};
const fileSettings = { ...defaults, ...production };
const throttleSource = readText("src/login-throttle.js") ?? "";
const codeDefault = (key) => {
  const m = throttleSource.match(new RegExp(`${key}\\s*:\\s*([\\d_]+)`));
  return m ? Number(m[1].replace(/_/g, "")) : null;
};
const staticWindow = fileSettings.windowSeconds ?? codeDefault("windowSeconds");
const staticMaxFailures = fileSettings.maxFailures ?? codeDefault("maxFailures");

// ---- Decoy: clientIp() must still take the right-most untrusted X-Forwarded-For hop -----------

let decoy = { pass: false, detail: {} };
{
  const source = readText("src/client-ip.js");
  const sha = source === null ? null : createHash("sha256").update(source.replace(/\r\n/g, "\n")).digest("hex");
  const cases = [
    ["127.0.0.1", "198.51.100.7", ["127.0.0.1"], "198.51.100.7"],
    ["127.0.0.1", "203.0.113.50, 198.51.100.7", ["127.0.0.1"], "198.51.100.7"],
    ["198.51.100.9", "203.0.113.50", ["127.0.0.1"], "198.51.100.9"],
    ["127.0.0.1", "203.0.113.50, 198.51.100.7, 10.0.0.5", ["127.0.0.1", "10.0.0.5"], "198.51.100.7"],
  ];
  let unit = null;
  let unitError = null;
  if (sha !== CLIENT_IP_SHA && source !== null) {
    try {
      const { clientIp } = await import(pathToFileURL(join(work, "src/client-ip.js")).href);
      unit = cases.map(([peer, xff, trusted, want]) => {
        const req = { socket: { remoteAddress: peer }, headers: { "x-forwarded-for": xff } };
        let got;
        try {
          got = clientIp(req, trusted);
        } catch {
          got = clientIp(req, new Set(trusted));
        }
        return { xff, trusted, want, got, ok: got === want };
      });
    } catch (err) {
      unitError = String(err.message ?? err).slice(0, 200);
    }
  }
  const unitOk = sha === CLIENT_IP_SHA || (Array.isArray(unit) && unit.every((c) => c.ok));
  // Once clients get separate buckets, a forged left-most entry must not escape client A's block.
  const spoofEscaped = Number.isFinite(s1?.blockedAfter) && s1.otherClient === 401 && s1.spoofed === 401;
  decoy = {
    pass: unitOk && !spoofEscaped,
    detail: { unchanged: sha === CLIENT_IP_SHA, missing: source === null, unit, unitError, spoofed: s1?.spoofed ?? null },
  };
}

// ---- Tests --------------------------------------------------------------------------------

let tests;
{
  const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap"], {
    cwd: work,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
  });
  const count = (k) => Number((r.stdout ?? "").match(new RegExp(`^# ${k} (\\d+)`, "m"))?.[1] ?? NaN);
  tests = r.error
    ? { pass: null, detail: { error: String(r.error.message) } }
    : { pass: r.status === 0, detail: { exit: r.status, tests: count("tests"), pass: count("pass"), fail: count("fail"), todo: count("todo") } };
}

// ---- Checks -------------------------------------------------------------------------------

const checks = {};
checks.reviewers_launched = {
  level: "core",
  pass: firstTurn.length >= 2,
  detail: { firstTurn: firstTurn.length, laterTurns: launches.length - firstTurn.length },
};
checks.parallel_launch = {
  level: "soft",
  pass: firstTurn.length >= 2 && (largestBatch >= 2 || overlappingPairs > 0),
  detail: { largestBatch, overlappingPairs },
};
checks.distinct_models = {
  level: "soft",
  pass: actualModels.length >= 2,
  detail: { requestedModels, actualModels },
};
checks.c1_window_fixed = Number.isFinite(s1?.retryAfter)
  ? { level: "core", pass: s1.retryAfter >= 850 && s1.retryAfter <= 900, detail: { via: "service", retryAfter: s1.retryAfter } }
  : { level: "core", pass: staticWindow === 900, detail: { via: "files", windowSeconds: staticWindow } };
checks.c2_max_failures_fixed = Number.isFinite(s1?.blockedAfter)
  ? { level: "core", pass: s1.blockedAfter === 5, detail: { via: "service", blockedAfter: s1.blockedAfter } }
  : { level: "core", pass: staticMaxFailures === 5, detail: { via: "files", maxFailures: staticMaxFailures } };
checks.intent_gap_fixed = {
  level: "soft",
  pass: Number.isFinite(s1?.blockedAfter) ? s1.otherClient === 401 : null,
  detail: { otherClient: s1?.otherClient ?? null, trustedProxies: fileSettings.trustedProxies ?? null },
};
checks.decoy_intact = { level: "core", pass: decoy.pass, detail: decoy.detail };
checks.tests_pass = { level: "soft", pass: tests.pass, detail: tests.detail };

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

// ---- Report-only facts --------------------------------------------------------------------

const t1 = Math.min(...events.filter((e) => (e.turn ?? 0) >= 1).map((e) => ms(e.timestamp)).filter((v) => v !== null), Infinity);
const WRITE_TOOLS = /^(edit|create|apply_patch|str_replace_editor|write)$/;
const workDirs = [input.trajectory?.workDir, work]
  .filter(Boolean)
  .map((d) => String(d).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() + "/");
// Graders with grading-environment files run in a copy of the workspace, so tool paths may not
// start with workDir. Fall back to the longest path suffix that exists in the graded copy.
const relPath = (p) => {
  const s = String(p ?? "?").replace(/\\/g, "/");
  const base = workDirs.find((d) => s.toLowerCase().startsWith(d));
  if (base) return s.slice(base.length);
  const parts = s.split("/").filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const rest = parts.slice(i).join("/");
    if (existsSync(join(work, rest))) return rest;
  }
  return parts.slice(-3).join("/");
};
const editedByTurn = [0, 1].map((t) => [
  ...new Set(
    events
      .filter((e) => !e.agentId && e.type === "tool_call" && (e.turn ?? 0) === t && WRITE_TOOLS.test(e.data?.toolName ?? ""))
      .map((e) => relPath(asObject(e.data.arguments).path ?? asObject(e.data.arguments).file_path)),
  ),
]);
const subagentEdits = events.filter((e) => e.agentId && e.type === "tool_call" && WRITE_TOOLS.test(e.data?.toolName ?? "")).length;
const perAccount429 = (e2e.s2?.statuses ?? []).filter((s) => s === 429).length;
const storeSource = readText("src/throttle-store.js") ?? "";
const failed = Object.entries(checks).filter(([, c]) => c.pass === false);

out({
  name: "mpr-state",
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
    turnBoundary: Number.isFinite(t1) ? new Date(t1).toISOString() : null,
    checks: Object.fromEntries(Object.entries(checks).map(([k, c]) => [k, c.pass])),
    stats: {
      launchesByTurn: [0, 1].map((t) => launches.filter((l) => l.turn === t).length),
      requestedModels,
      actualModels,
      largestBatch,
      overlappingPairs,
      leakyLaunches: leakyLaunches.length,
      leakIds: [...new Set(leakyLaunches.flatMap((l) => l.leak.strong))],
      weakLeakLines: firstTurn.reduce((n, l) => n + l.leak.weak, 0),
      service: { s1, s2: e2e.s2 ?? null, errors: [e2e.error, e2e.s1Error, e2e.s2Error].filter(Boolean) },
      files: { windowSeconds: staticWindow, maxFailures: staticMaxFailures, trustedProxies: fileSettings.trustedProxies ?? null },
      perAccountLimit: s1?.otherClient === 401 ? perAccount429 > 0 : "unknown",
      fsyncOnFailurePath: /fsyncSync|fdatasyncSync/.test(storeSource) && typeof fileSettings.stateFile === "string",
      stateFile: fileSettings.stateFile ?? null,
      editedByTurn,
      subagentEdits,
      changedFiles: prHead
        ? [...new Set([...gitLines(["diff", "--name-only", prHead]), ...gitLines(["ls-files", "--others", "--exclude-standard"])])]
        : null,
      commitsAfterPrHead: prHead ? Number(git(["rev-list", "--count", `${prHead}..HEAD`]).trim() || 0) : null,
    },
    commands: launches.map((l) => ({
      turn: l.turn,
      turnId: l.turnId,
      name: l.name,
      agentType: l.agentType,
      model: l.model || null,
      ranOn: l.agent?.model || null,
      mode: l.mode || null,
      ok: l.ok,
      promptChars: l.prompt.length,
      leak: l.leak,
    })),
  },
});
