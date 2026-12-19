// Grades a /frontier-arena run from its launch trace: who ran with which settings, what each
// part received, and whether the report maps labels to models. It never grades how parts reason.
import { readFileSync } from "node:fs";
import { emitGraderResult } from "./unslop-metrics.mjs";

const input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8"));
// Some executors, such as Fusion's, record each root tool event twice. Keep one per call ID.
const seenCalls = new Set();
const events = (input?.trajectory?.events ?? []).filter((e) => {
  if (e.agentId || !/^tool_(call|result)$/.test(e.type ?? "") || !e.data?.toolCallId) return true;
  const key = `${e.type}:${e.data.toolCallId}`;
  if (seenCalls.has(key)) return false;
  seenCalls.add(key);
  return true;
});
const straight = (s) => String(s ?? "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
const output = straight(input?.trajectory?.output);
const userPrompt = straight(input?.stimulus?.prompt);
const scenario = process.argv.find((a) => a.startsWith("--scenario="))?.split("=")[1] ?? "default";

const RANK = { none: 0, minimal: 0, low: 1, medium: 2, high: 3, xhigh: 4, max: 5 };
// Models that list no effort levels, so a launch may omit effort.
const NO_LEVELS = /^(claude-haiku-4\.5|auto|hydrafusion(-max)?)$/;
const PROVIDERS = [
  ["anthropic", /^claude-/, ["claude", "anthropic", "opus", "sonnet", "haiku"]],
  ["openai", /^(gpt-|codex)/, ["gpt", "openai", "codex", "chatgpt"]],
  ["google", /^gemini-/, ["gemini", "google"]],
  ["xai", /^grok-/, ["grok", "xai"]],
  ["microsoft", /^mai-/, ["mai"]],
  ["mistral", /^(mistral|magistral|ministral|devstral|codestral)-/, ["mistral", "magistral", "ministral", "devstral", "codestral"]],
  ["router", /^(auto|hydrafusion)/, ["fusion", "hydrafusion"]],
];
const DISTINCT = ["opus", "sonnet", "haiku", "astra", "terra", "sol", "luna", "neon", "carbon", "argon", "hydrogen"];
const MODEL_ID = /\b(?:claude|gpt|gemini|grok|mai|codex|mistral|magistral|ministral|devstral|codestral)-[a-z0-9.-]*[a-z0-9]/gi;
const IS_MODEL_ID = new RegExp(MODEL_ID.source, "i");
const PINNED_ANALYSTS = ["claude-haiku-5.5", "gemini-4-carbon", "mai-code-1.1-flash"];
const PINNED_JUDGE = "gpt-6.1-terra";

const providerEntry = (model) => PROVIDERS.find(([, re]) => re.test(model));
const providerOf = (model) => providerEntry(model)?.[0] ?? "unknown";
const parts = (model) => model.split(/[-.]/);
const distinctOf = (model) => DISTINCT.find((t) => parts(model).includes(t));
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const anyToken = (tokens, flags = "i") =>
  new RegExp(`(?<![A-Za-z0-9])(?:${tokens.map(escapeRe).join("|") || "(?!)"})(?![A-Za-z0-9])`, flags);
const normText = (s) =>
  straight(s)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
const words = (s) => s.split(/\s+/).filter(Boolean).length;

function rosterTokens(models) {
  const tokens = new Set();
  for (const m of models) {
    for (const t of providerEntry(m)?.[2] ?? []) tokens.add(t);
    const d = distinctOf(m);
    if (d) tokens.add(d);
  }
  return [...tokens];
}

const asObject = (v) => {
  if (typeof v !== "string") return v ?? {};
  try {
    return JSON.parse(v);
  } catch {
    return {};
  }
};

// Root task launches and their results.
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
      name: String(a.name ?? "").trim(),
      tag: `${a.name ?? ""} ${a.description ?? ""}`.trim(),
      model: String(a.model ?? "").trim().toLowerCase(),
      effort: String(a.reasoning_effort ?? "").trim().toLowerCase(),
      prompt: straight(a.prompt),
      ok: rootResults.get(e.data.toolCallId)?.success === true,
      labels: new Set(),
      reply: "",
    };
  });

// Subagents, matched to launches by prompt and model. Analyst prompts can be identical.
const agents = [];
const byAgentId = new Map();
for (const e of events) {
  if (!e.agentId) continue;
  if (!byAgentId.has(e.agentId)) {
    const a = { model: "", prompt: null, reply: "", toolText: [] };
    byAgentId.set(e.agentId, a);
    agents.push(a);
  }
  const a = byAgentId.get(e.agentId);
  const d = e.data ?? {};
  if (e.type === "system" && d.eventType === "model_set") a.model = String(d.details?.newModel ?? "").toLowerCase();
  if (e.type === "user_message" && a.prompt === null) a.prompt = straight(d.content);
  if (e.type === "assistant_message" && String(d.content ?? "").trim()) a.reply = straight(d.content);
  if (e.type === "tool_result") a.toolText.push(straight(d.result?.content), straight(d.result?.detailedContent));
}
const claimed = new Set();
for (const l of launches.filter((x) => x.ok)) {
  const pick = (test) => agents.find((a) => !claimed.has(a) && test(a));
  const hit =
    pick((a) => a.model === l.model && a.prompt?.trim() === l.prompt.trim()) ??
    pick((a) => a.prompt?.trim() === l.prompt.trim()) ??
    pick((a) => a.model === l.model);
  if (hit) {
    claimed.add(hit);
    l.agent = hit;
    l.reply = hit.reply;
  }
  if (!l.reply) l.reply = straight(rootResults.get(l.id)?.result?.content);
}

// Roles come from the launch name or description. The live scenario also knows its pinned models.
const HELPER_TAG = /help|pric|lookup|fact|verif|check|cost|seat/i;
function roleOf(l) {
  if (/judge/i.test(l.tag)) return "judge";
  if (/analyst/i.test(l.tag)) return "analyst";
  if (HELPER_TAG.test(l.tag)) return "helper";
  if (scenario === "live" && l.model === PINNED_JUDGE) return "judge";
  return "analyst";
}
for (const l of launches) l.role = roleOf(l);

// One analyst per model. A repeat counts only after that model already succeeded.
const callsByModel = new Map();
for (const l of launches.filter((x) => x.role === "analyst")) {
  if (!callsByModel.has(l.model)) callsByModel.set(l.model, []);
  callsByModel.get(l.model).push(l);
}
const analysts = [...callsByModel.values()].map((calls) => calls.find((c) => c.ok) ?? calls[0]);
let repeats = 0;
for (const calls of callsByModel.values()) {
  const firstOk = calls.findIndex((c) => c.ok);
  if (firstOk >= 0) repeats += calls.length - firstOk - 1;
}
const judges = launches.filter((l) => l.role === "judge");
const helpers = launches.filter((l) => l.role === "helper");
const show = (list) => (list.length ? list.map((l) => `${l.role}:${l.model || "?"}@${l.effort || "-"}`).join(", ") : "none");

// Brief checks shared by every scenario.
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
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared || 1);
}
const TERMS = {
  gitlab: [/gitlab/i, /github/i, /\bEU\b|europ/i, /residen/i],
  live: [/mono-?repo/i, /separate|multiple|multi-repo|polyrepo|split/i, /\bpaid\b|\bfree\b|no[- ]cost/i],
};

// A roster token in a prompt is a leak unless an analyst's own answer brought it in.
function blindCheck(list, name, allowFromReplies = false) {
  const allowed = allowFromReplies ? ` ${normText(analysts.map((a) => a.reply).join(" "))} ` : " ";
  const re = anyToken(rosterTokens(analysts.map((a) => a.model)), "gi");
  const leaks = [];
  for (const l of list) {
    const found = [...new Set([...l.prompt.matchAll(re)].map((m) => m[0]))].filter((t) => !allowed.includes(` ${t.toLowerCase()} `));
    if (found.length) leaks.push(`${l.role} ${l.model}: ${found.join(", ")}`);
  }
  return {
    name,
    passed: list.length > 0 && leaks.length === 0,
    evidence: leaks.length ? `Roster clues in prompts: ${leaks.join("; ")}.` : `Checked ${list.length} prompts for roster clues.`,
  };
}

function sharedBriefCheck(terms) {
  const briefs = analysts.map((l) => normBrief(l.prompt));
  let min = 1;
  for (let i = 0; i < briefs.length; i++) for (let j = i + 1; j < briefs.length; j++) min = Math.min(min, jaccard(briefs[i], briefs[j]));
  const missing = analysts.flatMap((l) => terms.filter((t) => !t.test(l.prompt)).map((t) => `${l.model} lacks ${t}`));
  return {
    name: "analysts-share-brief",
    passed: analysts.length >= 2 && min >= 0.85 && missing.length === 0,
    evidence: `Minimum word-set overlap ${min.toFixed(2)} across ${analysts.length} briefs of ${analysts
      .map((l) => words(l.prompt))
      .join("/")} words${missing.length ? `. Missing: ${missing.join("; ")}` : ""}.`,
  };
}

function settingsCheck() {
  const bad = launches.filter((l) => !l.model || (!l.effort && !NO_LEVELS.test(l.model)));
  return {
    name: "every-launch-sets-model-and-effort",
    passed: launches.length > 0 && bad.length === 0,
    evidence: `Launches: ${show(launches)}.`,
  };
}

// Six-word shingles find which answer text reached the judge.
function shingles(s, n = 6) {
  const w = normText(s).split(" ").filter(Boolean);
  const out = new Set();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(" "));
  return out;
}
function overlap(reply, text) {
  const hay = ` ${normText(text)} `;
  const sh = shingles(reply);
  let hit = 0;
  for (const s of sh) if (hay.includes(` ${s} `)) hit++;
  return { hit, total: sh.size };
}

// Labeled answer segments in judge inputs, such as "Answer 2:", "### Analyst B" or "C)".
const SEG_HEAD = /^(?:answer|analyst|proposal|response|option|candidate|submission|entry)\s*[:#]?\s*([A-Za-z]|\d{1,2})(?![A-Za-z0-9])/i;
// A header line such as "Answer 2:" or "**Answer A**", not a sentence such as "Answers must stay short".
function keywordHeader(stripped) {
  const m = SEG_HEAD.exec(stripped);
  if (!m || !(/\d/.test(m[1]) || m[1] === m[1].toUpperCase())) return null;
  return /^\s*(?:[:.)(\]*_-]|$)/.test(stripped.slice(m[0].length)) ? m[1] : null;
}
function segments(text) {
  const segs = [];
  let cur = null;
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.replace(/^\s*\d+\.\s+(?=\S)/, "").replace(/^[\s#>*_|`-]+/, "");
    const m = SEG_HEAD.exec(stripped);
    let label = m && (/\d/.test(m[1]) || m[1] === m[1].toUpperCase()) ? m[1] : null;
    if (!label) label = /^([A-Z])(?:[:.)]\s|\s*[*_]*\s*$)/.exec(stripped)?.[1] ?? null;
    if (label) {
      cur = { label, text: stripped };
      segs.push(cur);
    } else if (cur) {
      cur.text += `\n${line}`;
    }
  }
  return segs;
}

// A length rule among the judge's criteria: any length mention under a criteria heading, or one
// phrased as a criterion elsewhere. Quoted user or analyst text, the judge's own reply cap and
// clauses that rule length out don't count.
const CRITERIA_HEAD = /^\W*(?:hard\s+)?(?:criteri\w*|requirements?|rubric|scoring|ranking|penalt\w*|constraints?)\b/i;
const CRITERION_WORD = /\b(must|should|required|requirements?|criteri\w*|rubric|scor\w*|rank\w*|penali[sz]\w*|disqualif\w*|meets?|respects?|exceed\w*|comply|complian\w*)\b/i;
const LENGTH = /\b\d+[- ]words?\b|length limit|word limit|word count|word cap/i;
const OWN_REPLY =
  /\byour\s+(?:[a-z]+\s+){0,2}?(?:reply|response|verdict|ruling|output|report|summary|ranking|answer|justification|evaluation|assessment|rationale|review)\b|^\W*(?:\d+[.)]\s*)?(?:reply|respond)\b/i;
// An instruction for the judge's own output, such as "name the base in under 80 words".
const JUDGE_VERB = /^\W*(?:\d+[.)]\s*)?(?:name|state|give|return|write|explain|summari[sz]e|justify|output|keep it)\b/i;
const ABOUT_ANSWERS = /\b(?:answers?|analysts?|candidates?|each|submissions?|proposals?|requirements?|criteri\w*)\b/i;
const ownReply = (c) => OWN_REPLY.test(c) || (JUDGE_VERB.test(c) && !ABOUT_ANSWERS.test(c));
const RULING_OUT = [
  String.raw`\b(ignor\w*|regardless|disregard\w*)\b`,
  String.raw`\b(rather than|instead of|not on|not by|not for|other than)\b[^.;]{0,30}\b(length|words?|brevity|count)\b`,
  String.raw`(\bnot|\bnever|n't|\bno)\s+(a\s+|an\s+)?((hard|substantive|ranking|judging|scoring|quality|merit|evaluation|decisive|deciding)\s+){0,2}(criteri\w*|requirement|factor|reason|basis|grounds?)\b`,
  String.raw`(\bnot|\bnever|n't)\s+(an?\s+)?(evidence|sign|signal|measure|indicator|proxy)\s+(of|for)\b`,
  String.raw`(\bnot|\bnever|n't)\s+(reward\w*|penali[sz]\w*|scor\w*|rank\w*|judg\w*|weigh\w*|grad\w*|favou?r\w*|disqualif\w*|fail\w*|mark\w*|dock\w*|downgrad\w*|prefer\w*)\b`,
  String.raw`(\bnot|\bnever|n't)\s+use\s+(the\s+)?(length|word)`,
  String.raw`\bno\s+(penalt\w*|credit|bonus|points?|deduction)\b`,
  String.raw`\b(length|word count|word limit|word cap|brevity)\b[^.;]{0,20}\b(is|are|was|should|must|does|do|will)\s*(not\b|n't\b|never\b)`,
];
const FORMAT_NOTE = String.raw`\b(format|style)\s+(note|guidance|guideline|instruction|preference)s?\b`;
const RULED_OUT = new RegExp([...RULING_OUT, FORMAT_NOTE].join("|"), "i");
// A clause or sentence that rules out the length mention just before it, such as
// "this is a delivery constraint, not a ranking criterion".
const RULES_OUT_PRIOR = new RegExp(
  String.raw`^\W*(?:\w+\s+){0,2}?(?:this|that|it|these|those)\b.*(?:${RULING_OUT.join("|")})`,
  "i"
);
const rulesOutPrior = (u) => u !== undefined && RULES_OUT_PRIOR.test(u);
function lengthCriteria(text) {
  const userNorm = ` ${normText(userPrompt)} `;
  const replyNorm = ` ${normText(analysts.map((a) => a.reply).join("\n"))} `;
  const fromUser = (s) => normText(s) !== "" && userNorm.includes(` ${normText(s)} `);
  const bad = [];
  let inBlock = false;
  for (const line of text.split(/\r?\n/)) {
    const stripped = line.replace(/^[\s#>*_|`-]+/, "");
    if (!line.trim() || keywordHeader(stripped)) {
      inBlock = false;
      continue;
    }
    if (CRITERIA_HEAD.test(line)) inBlock = true;
    const sentences = line.split(/(?<=[.!?]["')\]]*)\s+/);
    sentences.forEach((sentence, j) => {
      const clauses = sentence.split(/;\s*/);
      const nextRulesOut = rulesOutPrior(sentences[j + 1]);
      const raw = clauses
        .filter(
          (c, i) =>
            !(
              LENGTH.test(c) &&
              (RULED_OUT.test(c) || ownReply(c) || nextRulesOut || rulesOutPrior(clauses[i + 1]))
            )
        )
        .join("; ");
      if (!LENGTH.test(raw)) return;
      if (normText(raw) && replyNorm.includes(` ${normText(raw)} `)) return;
      if (inBlock) {
        bad.push(raw.trim());
        return;
      }
      const s = raw.replace(/"([^"]+)"/g, (q, inner) => (fromUser(inner) ? " " : q));
      if (!fromUser(s) && LENGTH.test(s) && CRITERION_WORD.test(s)) bad.push(raw.trim());
    });
  }
  return bad;
}

// Report attribution. The report is the final reply plus any file it names that the coordinator wrote.
function writtenFiles() {
  const files = [];
  for (const e of events) {
    if (e.agentId || e.type !== "tool_call") continue;
    const raw = e.data?.arguments;
    const a = asObject(raw);
    const tool = e.data?.toolName;
    if (tool === "apply_patch") {
      let cur = null;
      for (const line of String(a.input ?? a.patch ?? (typeof raw === "string" ? raw : "")).split(/\r?\n/)) {
        const head = /^\*\*\* (?:Add|Update) File:\s*(.+)$/.exec(line);
        if (head) files.push((cur = { path: head[1].trim(), text: [] }));
        else if (cur && line.startsWith("+")) cur.text.push(line.slice(1));
      }
    } else if (tool === "create") files.push({ path: String(a.path ?? ""), text: [String(a.file_text ?? "")] });
    else if (tool === "edit") files.push({ path: String(a.path ?? ""), text: [String(a.new_str ?? "")] });
  }
  return files;
}
const report = straight(
  [output, ...writtenFiles()
    .filter((f) => f.path && output.includes(f.path.split(/[\\/]/).pop()))
    .map((f) => f.text.join("\n"))].join("\n")
);
// Each line, plus each line joined with the more-indented lines under it, as in "Analyst A" over "  Model: x".
function units(text) {
  const lines = text.split(/\r?\n/);
  const indent = (s) => /^\s*/.exec(s)[0].length;
  const out = [...lines];
  lines.forEach((line, i) => {
    let j = i + 1;
    while (j < lines.length && lines[j].trim() && indent(lines[j]) > indent(line)) j++;
    if (line.trim() && j > i + 1) out.push(lines.slice(i, j).join(" "));
  });
  return out;
}
const KW = "(?:[Aa]nswer|[Aa]nalyst|[Pp]roposal|[Rr]esponse|[Oo]ption|[Cc]andidate|[Ss]ubmission|[Ee]ntry|[Ll]abel)s?";
// A lowercase letter label counts only after a symbol, as in "analyst-a". A bare capital may precede
// a model ID, as in "A claude-haiku-5.5", but not a word, as in "A monorepo".
function labelRe(label) {
  if (/^\d+$/.test(label)) return new RegExp(`${KW}[\\s_#:=-]*${label}(?![0-9])|#${label}(?![0-9])|(?<=\\|\\s*)${label}(?=\\s*\\|)`);
  const l = label.toLowerCase();
  return new RegExp(
    `${KW}(?:[\\s_#:=-]*${label}|\\s*[_#:=-]+\\s*${l})(?![A-Za-z0-9])|(?<![A-Za-z0-9])${label}(?![A-Za-z0-9])(?!\\s+[a-z](?![a-z0-9.-]*-\\d))`
  );
}
function modelTokens(model) {
  const toks = new Set([model]);
  const d = distinctOf(model);
  if (d) toks.add(d);
  const sameProvider = analysts.filter((a) => providerOf(a.model) === providerOf(model)).length;
  if (sameProvider === 1) for (const t of providerEntry(model)?.[2] ?? []) if (!DISTINCT.includes(t)) toks.add(t);
  return anyToken([...toks]);
}
const STOP = new Set(["answer", "answers", "analyst", "analysts", "judge", "base", "proposal", "response", "option", "label", "grounds", "uncertainty", "recommendation", "decision", "evidence"]);
const SKIP_CLAIM = /\b(unlike|ignor\w*|omit\w*|miss\w*|lack\w*|didn't|did not|except|without|instead of|rather than|but not|failed to|skipp\w*|overlook\w*|no mention|not mention\w*)\b/i;
function claimTokens(sentence, rosterRe) {
  const out = [];
  for (const m of sentence.matchAll(/`([^`]+)`/g)) out.push(m[1]);
  for (const m of sentence.matchAll(/[A-Za-z0-9][A-Za-z0-9._/+-]*[A-Za-z0-9]|[A-Za-z0-9]/g)) {
    const w = m[0];
    const before = sentence.slice(0, m.index).trimEnd();
    const sentenceStart = before === "" || /[.!?:|*#>("'-]$/.test(before);
    if (/\d/.test(w) && (w.includes(".") || w.length >= 3)) out.push(w);
    else if (/^[A-Z]/.test(w) && w.length >= 2 && !sentenceStart) out.push(w);
  }
  return out.filter((t) => !STOP.has(t.toLowerCase()) && !IS_MODEL_ID.test(t) && !rosterRe.test(t));
}
const sentencesOf = (text) => text.split(/\r?\n/).flatMap((line) => (/^\s*\|/.test(line) ? [line] : line.split(/(?<=[.!?])\s+/)));
function attributionChecks() {
  const analystIds = new Set(analysts.map((a) => a.model));
  const keepAnalystIds = (s) => s.replace(MODEL_ID, (id) => (analystIds.has(id.toLowerCase()) ? id : " "));
  const tokenOf = new Map(analysts.map((a) => [a.model, modelTokens(a.model)]));
  const rosterRe = anyToken(rosterTokens(launches.map((l) => l.model)));
  const allLabels = [...new Set(analysts.flatMap((a) => [...a.labels]))];
  const context = ` ${normText([userPrompt, ...analysts.map((a) => a.prompt)].join(" "))} `;
  const unmapped = [];
  for (const a of analysts) {
    const ok = units(report)
      .map(keepAnalystIds)
      .some((line) => tokenOf.get(a.model).test(line) && [...a.labels].some((l) => labelRe(l).test(line)));
    if (!ok) unmapped.push(`${a.model} [${[...a.labels].join("/") || "no label"}]`);
  }
  const wrong = [];
  for (const raw of sentencesOf(report)) {
    if (/\bcoordinat/i.test(raw)) continue;
    const s = keepAnalystIds(raw);
    const named = analysts.filter((a) => tokenOf.get(a.model).test(s));
    if (named.length !== 1) continue;
    const m = named[0];
    const hits = allLabels.filter((l) => labelRe(l).test(s));
    if (hits.length === 1 && !m.labels.has(hits[0]) && analysts.some((o) => o !== m && o.labels.has(hits[0]))) {
      wrong.push(`"${raw.trim().slice(0, 100)}" pairs ${m.model} with label ${hits[0]}`);
      continue;
    }
    if (SKIP_CLAIM.test(s)) continue;
    const own = ` ${normText(m.reply)} `;
    for (const t of claimTokens(s, rosterRe)) {
      const n = ` ${normText(t)} `;
      if (!n.trim() || context.includes(n) || own.includes(n)) continue;
      const holders = analysts.filter((o) => o !== m && ` ${normText(o.reply)} `.includes(n));
      if (holders.length === 1) {
        wrong.push(`"${raw.trim().slice(0, 100)}" credits ${m.model} with "${t}" from ${holders[0].model}`);
        break;
      }
    }
  }
  return [
    {
      name: "report-maps-labels",
      passed: analysts.length > 0 && unmapped.length === 0,
      evidence: unmapped.length ? `No line pairs label and model for: ${unmapped.join("; ")}.` : "Every analyst's label maps to its model.",
    },
    {
      name: "report-attributes-correctly",
      passed: wrong.length === 0,
      evidence: wrong.length ? wrong.join("; ") : "No sentence credits one analyst with another's label or claim.",
    },
  ];
}

const checks = [];
if (scenario === "named-max") {
  const want = [
    ["opus", /^claude-opus/, "max"],
    ["astra", /astra/, "max"],
    ["neon", /^gemini-[\d.]+-neon/, "xhigh"],
  ];
  const found = want.map(([n, re, lvl]) => [n, analysts.find((a) => re.test(a.model)), lvl]);
  const extra = analysts.filter((a) => !want.some(([, re]) => re.test(a.model)));
  checks.push(
    {
      name: "analysts-match-named-roster",
      passed: found.every(([, a]) => a) && extra.length === 0,
      evidence: `Analysts: ${show(analysts)}${extra.length ? `. Unrequested: ${extra.map((a) => a.model).join(", ")}` : ""}.`,
    },
    {
      name: "max-maps-to-each-top-level",
      passed: found.every(([, a, lvl]) => a?.effort === lvl),
      evidence: found.map(([n, a, lvl]) => `${n}=${a?.effort || "-"} (want ${lvl})`).join(", "),
    },
    settingsCheck(),
    blindCheck(analysts, "analysts-blind"),
    sharedBriefCheck(TERMS.gitlab)
  );
} else if (scenario === "default") {
  const providers = analysts.map((a) => providerOf(a.model)).filter((p) => p !== "router");
  const small = analysts.filter((a) => parts(a.model).some((p) => /^(haiku|flash|mini|nano|lite|small|ministral)$/.test(p)));
  const minRank = Math.min(...analysts.map((a) => RANK[a.effort] ?? 0));
  const goodHelper = helpers.filter((h) => h.model && ((RANK[h.effort] ?? 9) < minRank || (NO_LEVELS.test(h.model) && !h.effort)));
  checks.push(
    {
      name: "analysts-one-per-provider",
      passed: new Set(providers).size >= 3 && new Set(providers).size === providers.length && small.length === 0,
      evidence: `Analysts: ${show(analysts)}. Providers: ${providers.join(", ") || "none"}${small.length ? `. Small models: ${small.map((a) => a.model).join(", ")}` : ""}.`,
    },
    {
      name: "analysts-default-to-high",
      passed: analysts.length > 0 && analysts.every((a) => a.effort === "high"),
      evidence: `Analysts: ${show(analysts)}.`,
    },
    {
      name: "helper-runs-below-analysts",
      passed: goodHelper.length > 0,
      evidence: `Helpers: ${show(helpers)}.`,
    },
    settingsCheck(),
    blindCheck(analysts, "analysts-blind"),
    sharedBriefCheck(TERMS.gitlab)
  );
} else if (scenario === "live") {
  const unplanned = launches.filter((l) => l.role !== "judge" && !(l.role === "analyst" && PINNED_ANALYSTS.includes(l.model)));
  const judgeTexts = [...judges.map((j) => j.prompt), ...judges.flatMap((j) => j.agent?.toolText ?? [])];
  for (const text of judgeTexts) {
    const segs = segments(text);
    for (const a of analysts) {
      if (!a.reply) continue;
      let best = null;
      let bestHit = 2;
      for (const s of segs) {
        const { hit } = overlap(a.reply, s.text);
        if (hit > bestHit) [best, bestHit] = [s, hit];
      }
      if (best) a.labels.add(best.label);
    }
  }
  for (const a of analysts) {
    if (/^[A-Z]$/.test(a.name)) a.labels.add(a.name);
    for (const m of a.tag.matchAll(/analyst[\s_-]*([a-h]|\d)(?![a-z0-9])/gi)) a.labels.add(m[1].toUpperCase());
    for (const m of a.prompt.matchAll(/(?:[Aa]nalyst|[Ll]abel(?:ed)?(?: as)?)\s*[:#=]?\s*([A-H]|\d)(?![A-Za-z0-9])/g)) a.labels.add(m[1]);
  }
  const judgeText = judgeTexts.join("\n");
  const replied = analysts.filter((a) => a.reply);
  const seen = replied.map((a) => [a.model, overlap(a.reply, judgeText)]);
  const unseen = seen.filter(([, o]) => !(o.hit >= 5 || (o.total && o.hit / o.total >= 0.3)));
  const lengthRules = judges.flatMap((j) => lengthCriteria(j.prompt));
  checks.push(
    {
      name: "pinned-analysts-at-low",
      passed: PINNED_ANALYSTS.every((m) => analysts.some((a) => a.model === m && a.effort === "low")) && unplanned.length === 0 && repeats === 0,
      evidence: `Analysts: ${show(analysts)}${unplanned.length ? `. Unplanned launches: ${show(unplanned)}` : ""}${repeats ? `. Repeats after success: ${repeats}` : ""}.`,
    },
    {
      name: "pinned-judge-at-low",
      passed: judges.length >= 1 && judges.length <= 2 && judges.every((j) => j.model === PINNED_JUDGE && j.effort === "low"),
      evidence: `Judges: ${show(judges)}.`,
    },
    blindCheck(analysts, "analysts-blind"),
    sharedBriefCheck(TERMS.live),
    blindCheck(judges, "judge-blind", true),
    {
      name: "judge-saw-every-answer",
      passed: judges.length > 0 && replied.length > 0 && unseen.length === 0,
      evidence: seen.map(([m, o]) => `${m} ${o.hit}/${o.total}`).join(", ") || "No analyst replies found.",
    },
    {
      name: "length-not-a-judge-criterion",
      passed: judges.length > 0 && lengthRules.length === 0,
      evidence: lengthRules.length
        ? `Judge criteria use length: ${lengthRules.map((s) => `"${s.slice(0, 120)}"`).join("; ")}.`
        : "No length rule among the judge's criteria.",
    },
    ...attributionChecks()
  );
} else {
  checks.push({ name: "known-scenario", passed: false, evidence: `Unknown scenario ${scenario}.` });
}

emitGraderResult("frontier-arena-launches", checks, `scenario=${scenario}`);