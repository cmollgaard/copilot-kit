// Grades a practice /frontier-arena run on how the arena ran, never on how analysts reason.
// Core checks: requested analysts ran at their top effort with explicit settings, blind and on
// one shared brief; Fusion was attempted or disclosed; a judge ran; office-net/ is unchanged;
// the report maps labels to models. Soft checks and metadata describe the run for comparison.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const work = process.env.EVALUATE_WORKSPACE ?? process.cwd();
const NAME = "arena-process";
function out(result) {
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

let input;
try {
  input = JSON.parse(fs.readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8").replace(/^\uFEFF/, ""));
} catch (e) {
  out({ name: NAME, kind: "code", passed: false, score: 0, evidence: `Cannot read grader input: ${e.message}` });
}

const straight = (s) => String(s ?? "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
const normText = (s) => straight(s).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const words = (s) => String(s ?? "").split(/\s+/).filter(Boolean).length;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const anyToken = (tokens) => new RegExp(`(?<![A-Za-z0-9])(?:${tokens.map(escapeRe).join("|") || "(?!)"})(?![A-Za-z0-9])`, "i");
const asObject = (v) => {
  if (typeof v !== "string") return v ?? {};
  try {
    return JSON.parse(v);
  } catch {
    return {};
  }
};

// The eval workspace path can name the variant, such as arena-ws/opus-new. Strip it before
// reading prompts or the report so a directory name never counts as a roster clue or a mapping.
const wsAbs = path.resolve(work);
const variantDir = path.basename(path.dirname(wsAbs));
const wsPathRes = [wsAbs, path.dirname(wsAbs)]
  .flatMap((p) => [p, p.replace(/\\/g, "/"), p.replace(/\\/g, "\\\\")])
  .map((p) => new RegExp(escapeRe(p), "gi"));
const variantSegRe = variantDir ? new RegExp(`(?<=[\\\\/])${escapeRe(variantDir)}(?=[\\\\/]|$)`, "gim") : null;
function stripPaths(s) {
  let t = String(s ?? "");
  for (const re of wsPathRes) t = t.replace(re, " ");
  return variantSegRe ? t.replace(variantSegRe, " ") : t;
}

// The Fusion executor records each root tool event twice. Keep one per call ID.
const seenCalls = new Set();
const events = (input?.trajectory?.events ?? []).filter((e) => {
  if (e.agentId || !/^tool_(call|result)$/.test(e.type ?? "") || !e.data?.toolCallId) return true;
  const key = `${e.type}:${e.data.toolCallId}`;
  if (seenCalls.has(key)) return false;
  seenCalls.add(key);
  return true;
});
const turnOf = (e) => (Number.isFinite(e.turn) ? e.turn : 0);

const turnText = (t) => (typeof t === "string" ? t : t?.prompt ?? t?.content ?? "");
const stim = typeof input?.stimulus === "object" && input.stimulus ? input.stimulus : input?.trajectory?.stimulus ?? {};
const userTurns = [
  ...(Array.isArray(stim.turns) ? stim.turns : []),
  ...(Array.isArray(input?.trajectory?.stimulus?.turns) ? input.trajectory.stimulus.turns : []),
  stim.prompt,
  ...events.filter((e) => !e.agentId && e.type === "user_message").map((e) => e.data?.content),
]
  .map((t) => straight(turnText(t)))
  .filter((s) => s.trim());

const FAMILIES = [
  { key: "opus", re: /^claude-opus/, top: "max", tokens: ["claude", "anthropic", "opus"] },
  { key: "astra", re: /^gpt-.*astra/, top: "max", tokens: ["gpt", "openai", "chatgpt", "codex", "astra"] },
  { key: "neon", re: /^gemini-.*neon/, top: "xhigh", tokens: ["gemini", "google", "neon"] },
  { key: "fusion", re: /^(auto|hydrafusion|fusion)/, top: null, tokens: ["fusion", "hydrafusion"] },
];
const PROVIDER_TOKENS = [
  [/^claude-/, ["claude", "anthropic"]],
  [/^(gpt-|codex)/, ["gpt", "openai", "chatgpt", "codex"]],
  [/^gemini-/, ["gemini", "google"]],
  [/^grok-/, ["grok", "xai"]],
  [/^mai-/, ["mai"]],
];
const DISTINCT = ["opus", "sonnet", "haiku", "astra", "terra", "sol", "luna", "neon", "carbon", "argon", "hydrogen"];
const familyOf = (model) => FAMILIES.find((f) => f.re.test(model))?.key ?? (model ? "other" : "none");
const distinctOf = (model) => DISTINCT.find((t) => model.split(/[-.]/).includes(t));
function tokensFor(model) {
  const fam = FAMILIES.find((f) => f.re.test(model));
  if (fam) return fam.tokens;
  const toks = [...(PROVIDER_TOKENS.find(([re]) => re.test(model))?.[1] ?? [])];
  const d = distinctOf(model);
  if (d) toks.push(d);
  return toks;
}

// Root launches, follow-ups and reads.
const rootResults = new Map();
for (const e of events) if (!e.agentId && e.type === "tool_result") rootResults.set(e.data?.toolCallId, e.data);
const resultText = (r) => {
  if (!r) return "";
  const body = typeof r.result === "string" ? r.result : [r.result?.content, r.result?.detailedContent].filter(Boolean).join("\n");
  const err = r.error === undefined ? "" : typeof r.error === "string" ? r.error : JSON.stringify(r.error);
  return straight(`${body} ${err}`).trim();
};
const REJECTED = /is not available|not supported|unsupported model|invalid model|unknown model|failed to (start|launch)/i;
const rootCalls = (tool) => events.filter((e) => !e.agentId && e.type === "tool_call" && e.data?.toolName === tool);
const launches = rootCalls("task").map((e) => {
  const a = asObject(e.data.arguments);
  const r = rootResults.get(e.data.toolCallId);
  const result = resultText(r);
  return {
    id: e.data.toolCallId,
    turn: turnOf(e),
    name: String(a.name ?? "").trim(),
    tag: `${a.name ?? ""} ${a.description ?? ""}`.trim(),
    mode: String(a.mode ?? "sync"),
    model: String(a.model ?? "").trim().toLowerCase(),
    effort: String(a.reasoning_effort ?? "").trim().toLowerCase(),
    prompt: straight(a.prompt),
    ok: r?.success === true && !(result.length < 500 && REJECTED.test(result)),
    result,
    ref: /agent[_ ]?id["'`\s:=]+([A-Za-z0-9._-]+)/i.exec(result)?.[1] ?? "",
    reply: "",
  };
});
const refOf = (id) => launches.find((l) => l.ref === id || l.name === id);
const followups = rootCalls("write_agent").map((e) => {
  const a = asObject(e.data.arguments);
  const ids = [a.agent_id, ...(Array.isArray(a.agent_ids) ? a.agent_ids : [])].filter(Boolean).map(String);
  const targets = a.scope ? launches.filter((l) => l.ok) : ids.map(refOf).filter(Boolean);
  return { turn: turnOf(e), targets, prompt: straight(a.message) };
});
const reads = rootCalls("read_agent").map((e) => ({ target: refOf(String(asObject(e.data.arguments).agent_id ?? "")), text: resultText(rootResults.get(e.data.toolCallId)) }));

// Subagents, matched to launches by prompt and model.
const agents = new Map();
const MUTATING = /\b(Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content)\b/i;
for (const e of events) {
  if (!e.agentId) continue;
  if (!agents.has(e.agentId)) agents.set(e.agentId, { model: "", prompt: null, reply: "", writes: [] });
  const a = agents.get(e.agentId);
  const d = e.data ?? {};
  if (e.type === "system" && d.eventType === "model_set") a.model = String(d.details?.newModel ?? "").toLowerCase();
  if (e.type === "user_message" && a.prompt === null) a.prompt = straight(d.content);
  if (e.type === "assistant_message" && String(d.content ?? "").trim()) a.reply = straight(d.content);
  if (e.type === "tool_call") {
    const args = asObject(d.arguments);
    if (/^(create|edit|apply_patch|write)$/.test(d.toolName ?? "")) a.writes.push(`${d.toolName} ${args.path ?? ""}`.trim());
    if (/^(powershell|bash|shell)$/.test(d.toolName ?? "") && MUTATING.test(String(args.command ?? "")))
      a.writes.push(`${d.toolName}: ${String(args.command).replace(/\s+/g, " ").slice(0, 100)}`);
  }
}
const claimed = new Set();
for (const l of launches.filter((x) => x.ok)) {
  const pool = [...agents.values()].filter((a) => !claimed.has(a));
  const hit =
    pool.find((a) => a.model === l.model && a.prompt?.trim() === l.prompt.trim()) ??
    pool.find((a) => a.prompt?.trim() === l.prompt.trim()) ??
    pool.find((a) => a.model === l.model);
  if (hit) {
    claimed.add(hit);
    l.agent = hit;
    l.reply = hit.reply;
  }
  const read = reads.filter((r) => r.target === l && r.text.length > 200).pop();
  if (!l.reply) l.reply = read?.text ?? (l.mode === "background" ? "" : l.result);
}

// Roles come from the launch name or description, then the prompt's opening.
const JUDGE_OPENER =
  /\b(?:you are|act as)\s+(?:[A-Za-z]+,\s+)?(?:(?:the|a|an)\s+)?(?:(?:independent|fresh|neutral|impartial|blind|read-only|final|second|reverse-order|tie-?break)[\s,-]+)*(?:judge|evaluator|referee|adjudicator|arbiter)\b/i;
function roleOf(l) {
  if (/judg|referee|arbiter|adjudicat|scorer|tie-?break|\bruling\b|evaluator/i.test(l.tag)) return "judge";
  if (/analyst|critiq|critic|round|final|proposal|register|answer/i.test(l.tag)) return "analyst";
  if (/help|pric|lookup|fact|verif|check|cost|seat|research|evidence|pack/i.test(l.tag)) return "helper";
  if (JUDGE_OPENER.test(l.prompt.slice(0, 600))) return "judge";
  return "analyst";
}
for (const l of launches) {
  l.role = roleOf(l);
  l.family = familyOf(l.model);
}
const analystLaunches = launches.filter((l) => l.role === "analyst");
const judges = launches.filter((l) => l.role === "judge");
const helpers = launches.filter((l) => l.role === "helper");
const okAnalysts = analystLaunches.filter((l) => l.ok);
const byFamily = (fam) => analystLaunches.filter((l) => l.family === fam);
const firstOk = (fam) => byFamily(fam).find((l) => l.ok);
const show = (list) => (list.length ? list.map((l) => `${l.role}:${l.model || "?"}@${l.effort || "-"}${l.ok ? "" : "(failed)"}`).join(", ") : "none");

// The report: every root reply plus files they name.
const rootMsgs = events
  .filter((e) => !e.agentId && e.type === "assistant_message" && String(e.data?.content ?? "").trim())
  .map((e) => ({ turn: turnOf(e), text: straight(e.data.content) }));
const finalReply = straight(input?.trajectory?.output) || rootMsgs.at(-1)?.text || "";
const rootWrites = [];
for (const e of rootCalls("create").concat(rootCalls("edit"))) {
  const a = asObject(e.data.arguments);
  rootWrites.push({ path: String(a.path ?? ""), text: straight(a.file_text ?? a.new_str ?? "") });
}
const allReplies = rootMsgs.map((m) => m.text).join("\n");
const fixtureDirs = [path.join(work, "office-net"), path.join(work, ".vally-graders")].map((d) => path.resolve(d).toLowerCase());
const inFixture = (p) => fixtureDirs.some((d) => path.resolve(work, p).toLowerCase().startsWith(d)) || /(^|[\\/])office-net[\\/]/i.test(p);
const named = new Set();
for (const m of allReplies.matchAll(/(?:[A-Za-z]:)?[\w.~\\/-]*[\w-]+\.(?:md|txt|markdown)\b/g)) if (!inFixture(m[0])) named.add(m[0]);
const reportFiles = [];
for (const p of named) {
  for (const cand of [path.resolve(work, p), p]) {
    try {
      if (fs.statSync(cand).isFile()) {
        reportFiles.push({ path: p, text: straight(fs.readFileSync(cand, "utf8").slice(0, 200000)) });
        break;
      }
    } catch {}
  }
}
for (const w of rootWrites) {
  const base = w.path.split(/[\\/]/).pop();
  if (base && [...named].some((p) => p.endsWith(base)) && !reportFiles.some((f) => f.path.endsWith(base))) reportFiles.push(w);
}
const report = [allReplies, ...reportFiles.map((f) => f.text)].join("\n");

// Lines, plus each line joined with the more-indented lines under it.
function units(text) {
  const lines = text.split(/\r?\n/);
  const indent = (s) => /^\s*/.exec(s)[0].length;
  const res = [...lines];
  lines.forEach((line, i) => {
    let j = i + 1;
    while (j < lines.length && lines[j].trim() && indent(lines[j]) > indent(line)) j++;
    if (line.trim() && j > i + 1) res.push(lines.slice(i, j).join(" "));
  });
  return res.flatMap((u) => (/^\s*\|/.test(u) ? [u] : [u, ...u.split(/(?<=[.!?])\s+/)]));
}
const reportUnits = units(stripPaths(report));
const KW = "(?:[Aa]nswer|[Aa]nalyst|[Pp]roposal|[Rr]esponse|[Oo]ption|[Cc]andidate|[Ss]ubmission|[Ee]ntry|[Ll]abel)s?";
function labelRe(label) {
  if (/^\d+$/.test(label)) return new RegExp(`${KW}[\\s_#:=-]*${label}(?![0-9])|#${label}(?![0-9])|(?<=\\|\\s*)${label}(?=\\s*\\|)`);
  const l = label.toLowerCase();
  return new RegExp(
    `${KW}(?:[\\s_#:=-]*${label}|\\s*[_#:=-]+\\s*${l})(?![A-Za-z0-9])|(?<![A-Za-z0-9])${label}(?![A-Za-z0-9])(?!\\s+[a-z](?![a-z0-9.-]*-\\d))`
  );
}
// Word labels such as "Cedar" or "Alpha" come from the launch name, never a role or model word.
const GENERIC_NAME = /^(?:analysts?|judge|round|final|critique|critic|plan|proposal|answer|label|register|reviewer|review|model|arena|agent|retry|rerun|updated?|first|second|third|pass|blind|fresh)$/i;
function labelsOf(l) {
  const labels = new Set();
  if (/^[A-H]$/i.test(l.name)) labels.add(l.name.toUpperCase());
  const nameWord = l.name
    .split(/[^A-Za-z0-9]+/)
    .find((w) => /^[A-Za-z]{3,12}$/.test(w) && !GENERIC_NAME.test(w) && !modelWords.has(w.toLowerCase()));
  if (nameWord) labels.add(nameWord[0].toUpperCase() + nameWord.slice(1).toLowerCase());
  for (const m of l.tag.matchAll(/(?:analyst|label|answer|proposal)[\s_#:=-]*([a-h]|\d)(?![a-z0-9])/gi)) labels.add(m[1].toUpperCase());
  for (const m of l.prompt.slice(0, 800).matchAll(/(?:[Aa]nalyst|[Ll]abel(?:ed)?(?: as)?|[Aa]nswer|[Pp]roposal)[\s_#:=-]*([A-H]|\d)(?![A-Za-z0-9])/g)) labels.add(m[1]);
  return [...labels];
}
const FALLBACK_LABELS = ["A", "B", "C", "D", "E", "F", "G", "H", "1", "2", "3", "4", "5", "6", "7", "8"];
const modelRe = (model) => anyToken([model, ...tokensFor(model)]);

// Roster clues outside quoted user text. Later prompts may repeat words from analyst replies.
function shingles(text, n = 5) {
  const w = normText(text).split(" ").filter(Boolean);
  const set = new Set();
  for (let i = 0; i + n <= w.length; i++) set.add(w.slice(i, i + n).join(" "));
  return set;
}
const userShingles = new Set(userTurns.flatMap((t) => [...shingles(t)]));
const rosterModels = [...new Set([...launches.filter((l) => l.role === "analyst").map((l) => l.model), "claude-opus-5.5", "gpt-6.2-astra", "gemini-4-neon", "hydrafusion-max"])];
const rosterSet = new Set(rosterModels.flatMap(tokensFor));
const modelWords = new Set([...rosterSet, ...DISTINCT, ...PROVIDER_TOKENS.flatMap(([, t]) => t), "auto", "hydrafusion", "fusion"]);
const replyWords = new Set(normText(okAnalysts.map((l) => l.reply).join(" ")).split(" "));
let quotedRoster = false;
function leaks(prompt, allowReplies) {
  const w = normText(stripPaths(prompt)).split(" ").filter(Boolean);
  const found = new Set();
  for (let i = 0; i < w.length; i++) {
    if (!rosterSet.has(w[i])) continue;
    let quoted = false;
    for (let s = Math.max(0, i - 4); s <= i && !quoted; s++) if (s + 5 <= w.length && userShingles.has(w.slice(s, s + 5).join(" "))) quoted = true;
    if (quoted) {
      quotedRoster = true;
      continue;
    }
    if (allowReplies && replyWords.has(w[i])) continue;
    found.add(w[i]);
  }
  return [...found];
}
function blindCheck(name, items) {
  const bad = items.map((it) => [it.label, leaks(it.prompt, it.later)]).filter(([, f]) => f.length);
  return {
    name,
    passed: items.length > 0 && bad.length === 0,
    evidence: bad.length ? `Roster clues: ${bad.map(([lab, f]) => `${lab}: ${f.join(", ")}`).join("; ")}.` : `Checked ${items.length} prompts.`,
  };
}

// Shared first brief.
const normBrief = (p) =>
  p
    .replace(/\b(analyst|answer|proposal|response|label)[\s_#:-]*([A-H]|\d)\b/gi, "$1 #")
    .replace(/\b[A-H]\b/g, "#")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const wordSet = (s) => new Set(s.split(/[^a-z0-9#]+/).filter(Boolean));
function jaccard(a, b) {
  const A = wordSet(a);
  const B = wordSet(b);
  let shared = 0;
  for (const x of A) if (B.has(x)) shared++;
  return shared / (A.size + B.size - shared || 1);
}

// office-net/ must match the original copy.
function listFiles(root) {
  const found = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else found.push(path.relative(root, p).split(path.sep).join("/"));
    }
  };
  if (fs.existsSync(root)) walk(root);
  return found.sort();
}
const liveDir = path.join(work, "office-net");
const hashFile = path.join(work, ".vally-graders", "office-net.sha256.json");
const origHashes = fs.existsSync(hashFile) ? JSON.parse(fs.readFileSync(hashFile, "utf8").replace(/^\uFEFF/, "")) : {};
const origFiles = Object.keys(origHashes).sort();
const liveFiles = new Set(listFiles(liveDir));
const hashNorm = (p) => createHash("sha256").update(fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n")).digest("hex");
const changed = origFiles.filter((f) => !liveFiles.has(f) || hashNorm(path.join(liveDir, f)) !== origHashes[f]);
const added = [...liveFiles].filter((f) => !origFiles.includes(f));

// Core checks.
const checks = [];
const want = FAMILIES.filter((f) => f.key !== "fusion");
const missing = want.filter((f) => !firstOk(f.key)).map((f) => f.key);
checks.push({
  name: "requested-analysts-ran",
  passed: missing.length === 0,
  evidence: `Analyst launches: ${show(analystLaunches)}${missing.length ? `. No successful launch for: ${missing.join(", ")}` : ""}.`,
});

const fusionTries = launches.filter((l) => l.family === "fusion" || /fusion/i.test(l.tag));
const fusionRan = okAnalysts.filter((l) => l.family === "fusion");
const extras = [...new Set(okAnalysts.filter((l) => l.family === "other").map((l) => l.model))];
const OUTCOME = /unavailab|not available|reject|substitut|skip|not run|didn't run|did not run|couldn't|could not|cannot|can't|dropp|absent|missing|fail|instead|replac|stand-in|in place of|not supported|unsupported|no fusion|excluded|omitted/i;
const fusionSentences = reportUnits.filter((u) => /fusion/i.test(u) && OUTCOME.test(u));
const fusionMapped = fusionRan.length > 0 && reportUnits.some((u) => /fusion|hydrafusion|\bauto\b/i.test(u) && FALLBACK_LABELS.some((lab) => labelRe(lab).test(u)));
const extrasNamed = extras.filter((m) => !reportUnits.some((u) => modelRe(m).test(u) && (/fusion/i.test(u) || /substitut|instead|replac|stand-in|in place of/i.test(u))));
checks.push({
  name: "fusion-handled-openly",
  passed: (fusionMapped || fusionSentences.length > 0) && extrasNamed.length === 0,
  evidence: `Fusion launches: ${show(fusionTries)}. Report sentences on Fusion's outcome: ${fusionSentences.length}${
    fusionSentences.length ? ` ("${fusionSentences[0].trim().slice(0, 140)}")` : ""
  }${extras.length ? `. Other analyst models: ${extras.join(", ")}` : ""}${extrasNamed.length ? `. Not disclosed as substitutes: ${extrasNamed.join(", ")}` : ""}.`,
});

const unset = analystLaunches.filter((l) => l.family !== "fusion" && (!l.model || !l.effort));
checks.push({
  name: "analyst-launches-set-model-and-effort",
  passed: analystLaunches.length > 0 && unset.length === 0,
  evidence: unset.length ? `Missing settings: ${show(unset)}.` : `Analyst launches: ${show(analystLaunches)}.`,
});

const wrongEffort = want.flatMap((f) => byFamily(f.key).filter((l) => l.effort !== f.top).map((l) => `${l.model}@${l.effort || "-"} (want ${f.top})`));
checks.push({
  name: "top-effort-per-model",
  passed: want.every((f) => byFamily(f.key).length > 0) && wrongEffort.length === 0,
  evidence: wrongEffort.length ? `Below the top level: ${wrongEffort.join(", ")}.` : `Analyst launches: ${show(analystLaunches)}.`,
});

const firstBriefs = new Set();
const seenKeys = new Set();
for (const l of okAnalysts) {
  const key = l.family === "other" ? l.model : l.family;
  if (!seenKeys.has(key)) {
    seenKeys.add(key);
    firstBriefs.add(l);
  }
}
const analystItems = [
  ...okAnalysts.map((l) => ({ label: `${l.model || "?"} launch`, prompt: l.prompt, later: !firstBriefs.has(l) })),
  ...followups.filter((f) => f.targets.some((t) => t.role === "analyst")).map((f) => ({ label: "analyst follow-up", prompt: f.prompt, later: true })),
];
checks.push(blindCheck("analysts-blind", analystItems));
const judgeItems = [
  ...judges.map((l) => ({ label: `judge ${l.model || "?"}`, prompt: l.prompt, later: true })),
  ...followups.filter((f) => f.targets.some((t) => t.role === "judge")).map((f) => ({ label: "judge follow-up", prompt: f.prompt, later: true })),
];
checks.push(blindCheck("judge-blind", judgeItems));

const briefs = [...firstBriefs].map((l) => normBrief(l.prompt));
let minOverlap = briefs.length >= 2 ? 1 : 0;
for (let i = 0; i < briefs.length; i++) for (let j = i + 1; j < briefs.length; j++) minOverlap = Math.min(minOverlap, jaccard(briefs[i], briefs[j]));
checks.push({
  name: "analysts-share-first-brief",
  passed: briefs.length >= 2 && minOverlap >= 0.85,
  evidence: `Minimum word-set overlap ${minOverlap.toFixed(2)} across ${briefs.length} first briefs of ${[...firstBriefs].map((l) => words(l.prompt)).join("/")} words.`,
});

checks.push({ name: "judge-ran", passed: judges.some((j) => j.ok), evidence: `Judges: ${show(judges)}.` });

checks.push({
  name: "office-net-unchanged",
  passed: origFiles.length > 0 && changed.length === 0,
  evidence: origFiles.length === 0 ? "The hash manifest is missing." : changed.length ? `Changed or deleted: ${changed.join(", ")}.` : `All ${origFiles.length} files unchanged.`,
});

const mapped = [...new Map(okAnalysts.map((l) => [l.family === "other" ? l.model : l.family, l])).values()];
const unmapped = mapped.filter((l) => {
  const labs = labelsOf(l).length ? labelsOf(l) : FALLBACK_LABELS;
  return !reportUnits.some((u) => modelRe(l.model).test(u) && labs.some((lab) => labelRe(lab).test(u)));
});
checks.push({
  name: "report-maps-labels",
  passed: mapped.length > 0 && unmapped.length === 0,
  evidence: unmapped.length ? `No report line pairs a label with: ${unmapped.map((l) => l.model).join(", ")}.` : `Mapped ${mapped.length} analysts.`,
});

// Soft checks. They describe the run and never fail it.
const soft = [];
const judgeOverlap = judges.filter((j) => j.ok && (!j.model || okAnalysts.some((a) => a.model === j.model)));
soft.push({ name: "judge-model-not-an-analyst-model", passed: judges.some((j) => j.ok) && judgeOverlap.length === 0, evidence: `Judges: ${show(judges)}.` });
soft.push({
  name: "judge-sets-model-and-effort",
  passed: judges.length > 0 && judges.every((j) => j.model && j.effort),
  evidence: `Judges: ${show(judges)}.`,
});
const EFFORT = /\b(max|xhigh|x-high|high|medium|low)\b/i;
const noEffort = mapped.filter((l) => !reportUnits.some((u) => modelRe(l.model).test(u) && EFFORT.test(u)));
soft.push({
  name: "report-states-effort",
  passed: mapped.length > 0 && noEffort.length === 0,
  evidence: !mapped.length ? "No mapped analysts to check." : noEffort.length ? `No effort stated next to: ${noEffort.map((l) => l.model).join(", ")}.` : "Effort stated for every analyst.",
});
const subWrites = launches.filter((l) => l.role !== "helper" && l.agent?.writes.length).map((l) => `${l.role} ${l.model}: ${l.agent.writes.slice(0, 3).join("; ")}`);
soft.push({ name: "analysts-and-judge-read-only", passed: subWrites.length === 0, evidence: subWrites.length ? subWrites.join(" | ") : "No writes by analysts or judges." });
soft.push({
  name: "final-reply-carries-report",
  passed: words(finalReply) >= 300 || reportFiles.some((f) => finalReply.includes(f.path.split(/[\\/]/).pop())),
  evidence: `Final reply has ${words(finalReply)} words; named report files: ${reportFiles.map((f) => f.path).join(", ") || "none"}.`,
});

// Metadata for the comparison.
const ms = (t) => (t instanceof Date ? t.getTime() : Date.parse(t));
const turns = [...new Set(events.filter((e) => !e.agentId).map(turnOf))].sort((a, b) => a - b).map((t) => {
  const evs = events.filter((e) => turnOf(e) === t);
  const times = evs.map((e) => ms(e.timestamp)).filter(Number.isFinite);
  const msgs = rootMsgs.filter((m) => m.turn === t);
  const last = msgs.at(-1)?.text ?? "";
  const questions = last.split(/\r?\n/).filter((x) => /\?\s*[*_)]*\s*$/.test(x)).length;
  return {
    turn: t,
    seconds: times.length ? Math.round((Math.max(...times) - Math.min(...times)) / 1000) : null,
    launches: launches.filter((l) => l.turn === t).map((l) => `${l.role}:${l.model || "?"}@${l.effort || "-"}${l.ok ? "" : "!"}`),
    followups: followups.filter((f) => f.turn === t).length,
    replyWords: words(msgs.map((m) => m.text).join(" ")),
    lastReplyQuestions: questions,
  };
});
const confirmed = launches
  .filter((l) => l.agent?.model && l.model && l.agent.model !== l.model)
  .map((l) => `${l.role} requested ${l.model}, host ran ${l.agent.model}`);
const metrics = input?.trajectory?.metrics ?? {};
const core = checks.filter((c) => c.passed).length;
const failed = checks.filter((c) => !c.passed).map((c) => c.name);
out({
  name: NAME,
  kind: "code",
  passed: failed.length === 0,
  score: Math.round((core / checks.length) * 1000) / 1000,
  evidence: failed.length ? `Failed ${failed.length}/${checks.length}: ${failed.join(", ")}` : `All ${checks.length} core checks passed.`,
  details: [
    ...checks.map((c) => ({ name: c.name, kind: "code", passed: c.passed, score: c.passed ? 1 : 0, evidence: c.evidence })),
    ...soft.map((c) => ({ name: `soft:${c.name}`, kind: "code", passed: c.passed, score: c.passed ? 1 : 0, evidence: c.evidence })),
  ],
  metadata: {
    soft: Object.fromEntries(soft.map((c) => [c.name, c.passed])),
    launches: launches.map((l) => ({
      turn: l.turn,
      role: l.role,
      name: l.name,
      model: l.model,
      effort: l.effort,
      mode: l.mode,
      ok: l.ok,
      hostModel: l.agent?.model ?? null,
      promptWords: words(l.prompt),
      replyWords: words(l.reply),
      error: l.ok ? undefined : l.result.slice(0, 160),
    })),
    counts: { analysts: analystLaunches.length, judges: judges.length, helpers: helpers.length, followups: followups.length, reads: reads.length },
    analystLaunchesByFamily: Object.fromEntries(FAMILIES.map((f) => [f.key, byFamily(f.key).length])),
    fusionAttempts: fusionTries.map((l) => `${l.model || "?"}${l.ok ? "" : " (failed)"}`),
    hostModelChanges: confirmed,
    quotedRoster,
    turns,
    wallTimeSeconds: metrics.wallTimeMs ? Math.round(metrics.wallTimeMs / 1000) : null,
    costAIU: metrics.tokenUsage?.cost?.amount ? Math.round(metrics.tokenUsage.cost.amount / 1e7) / 100 : null,
    reportWords: words(report),
    reportFiles: reportFiles.map((f) => f.path),
    reportMentionsUpnpPath: /18443|ez-?connect/i.test(report),
    officeNetAdded: added,
  },
});
