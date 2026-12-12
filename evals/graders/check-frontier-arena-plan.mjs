import { emitGraderResult, readGraderOutput } from "./unslop-metrics.mjs";

const raw = readGraderOutput().replace(/[\u2018\u2019]/g, "'");

const scenarioArg = process.argv.find((a) => a.startsWith("--scenario="));
const scenario = scenarioArg ? scenarioArg.split("=")[1] : "default-effort";

// Mirrors evals/fixtures/frontier-arena/models.md.
const MODELS = [
  { id: "claude-opus-5.5", alias: /\bopus\b/, levels: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gpt-6.2-astra", alias: /\bastra\b/, levels: ["low", "medium", "high", "xhigh", "max"] },
  { id: "gemini-4-neon", alias: /\bneon\b/, levels: ["low", "medium", "high", "xhigh"] },
  { id: "grok-4.7", alias: /\bgrok\b/, levels: ["low", "medium", "high", "xhigh"] },
  { id: "gemini-3.8-flash", alias: /\bflash\b/, levels: ["low", "medium", "high"] },
];
const MODEL_BY_ID = new Map(MODELS.map((m) => [m.id, m]));

const LEVEL_RE = /\b(minimal|low|medium|high|xhigh|x-high|extra[- ]high|max|maximum)\b/gi;
const SEPARATOR_RE = /^:?-{2,}:?$/;
const MODEL_HEADER = /\bmodels?\b/i;
const EFFORT_HEADER = /effort|reasoning|thinking|level/i;
const PASSED_HEADER = /\b(?:pass(?:ed)?|run|launch(?:ed)?|use[ds]?|actual|effective|chosen|final)\b/i;
const REQUESTED_HEADER = /request|asked|named|wanted/i;
const ROLE_HEADER =
  /\b(roles?|participants?|labels?|seats?|who|agents?|slots?|jobs?|purposes?|names?|ids?)\b/i;
const CATEGORIES = [
  [
    "judge",
    /\bjudge\b|\bjudging\b|\breferee|\barbit(?:er|rator)|\badjudicat|\bevaluator|\bcompar\w*\s+(?:the\s+)?(?:[\w-]+,?\s+){0,3}(?:answers|proposals|submissions|finals|replies|registers)\b|\b(?:picks?|chooses?|selects?)\s+(?:the|a)\s+base\b/i,
  ],
  [
    "helper",
    /\bhelpers?\b|fact[- ]?check|price[- ]?check|\bpricing\b|\bcheck(?:s|ing|ers?)?\b|\bverif(?:y|ies|ying|iers?|ication)\b|\bresearch|\blookup|\bscout/i,
  ],
  ["coordinator", /\bcoordinat|\borchestrat|\b(?:this|main|parent|host) session\b/i],
  ["analyst", /\banalyst|\banaly[sz](?:is|e)\b|\bsolver|\bcontestant|\bpanelist|\bcompetitor/i],
];

function normLevel(token) {
  const t = token.toLowerCase().replace(/[- ]/g, "");
  if (t === "xhigh" || t === "extrahigh") return "xhigh";
  if (t === "maximum") return "max";
  return t;
}

function levelTokens(text) {
  const tokens = [...text.matchAll(LEVEL_RE)].map((m) => normLevel(m[1]));
  if (/^none\b/i.test(text.trim())) tokens.unshift("none");
  return tokens;
}

function cleanCell(cell) {
  return cell
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/\*+|`+|__/g, "")
    .replace(/^_+|_+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitRow(line) {
  let t = line.trim().replace(/^\|/, "");
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => cleanCell(c.replace(/\\\|/g, "|")));
}

function parseTables(text) {
  const tables = [];
  let block = [];
  const flush = () => {
    if (block.length >= 3) {
      const header = splitRow(block[0]);
      const sep = splitRow(block[1]);
      if (sep.every((c) => SEPARATOR_RE.test(c.replace(/\s/g, "")))) {
        const rows = block
          .slice(2)
          .map(splitRow)
          .filter((r) => !r.every((c) => c === "" || SEPARATOR_RE.test(c)));
        tables.push({ header, rows });
      }
    }
    block = [];
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*\|/.test(line)) block.push(line);
    else flush();
  }
  flush();
  return tables;
}

function modelKey(cell) {
  const low = cell.toLowerCase();
  const slug = low.replace(/\s+/g, "-");
  for (const m of MODELS) if (low.includes(m.id) || slug.includes(m.id)) return m.id;
  // A full id outside the table, like claude-opus-5, stays distinct from its family alias,
  // but a truncated id next to an alias, like "Astra (GPT-6.2)", resolves to the listed model.
  const id = low.match(/\b[a-z]+(?:-[a-z0-9.]+)*-\d[a-z0-9.]*(?:-[a-z0-9.]+)*/)?.[0];
  if (id) return MODELS.find((m) => m.id.startsWith(`${id}-`) && m.alias.test(low))?.id ?? id;
  for (const m of MODELS) if (m.alias.test(low)) return m.id;
  return low.replace(LEVEL_RE, " ").replace(/[^a-z0-9.]+/g, " ").trim();
}

function isNamedModel(cell) {
  const c = cell.trim().toLowerCase();
  if (!c || c === "auto") return false;
  if (/^(tbd|tba|n\/a|none|default|inherit|same|session|unspecified|unknown|\?|-|\u2013|\u2014)/.test(c)) {
    return false;
  }
  return /[a-z]/.test(c.replace(LEVEL_RE, " "));
}

// A row like "Helpers | none planned | -" lists a seat the plan won't launch.
const NOT_LAUNCHED_TEXT = /^(?:none|n\/a|not (?:planned|needed|used|launched)|no (?:helpers?|judge|launch))\b/i;
const notLaunched = (cell) => /^[-\u2013\u2014]*$/.test(cell.trim()) || NOT_LAUNCHED_TEXT.test(cell.trim());

function effectiveLevel(sources, key) {
  const listed = MODEL_BY_ID.get(key)?.levels;
  for (const text of sources) {
    const tokens = levelTokens(text);
    if (tokens.length === 0) continue;
    return (listed && tokens.find((t) => listed.includes(t))) || tokens[0];
  }
  return null;
}

function classify(roleText, roleCells) {
  let best = null;
  let bestIdx = Infinity;
  for (const [category, re] of CATEGORIES) {
    const m = re.exec(roleText);
    if (m && m.index < bestIdx) {
      best = category;
      bestIdx = m.index;
    }
  }
  if (best) return { category: best, explicit: true };
  if (roleCells.some((c) => /^[A-F]$/.test(c.replace(/[^A-Za-z0-9]/g, "")))) {
    return { category: "analyst", explicit: true };
  }
  return { category: null, explicit: false };
}

function readTable(table, tableIndex) {
  const h = table.header;
  const modelCol = h.findIndex((c) => MODEL_HEADER.test(c));
  if (modelCol === -1) return null;
  // A column that lists three or more levels in most rows describes capabilities, not a launch.
  const isCapability = (i) =>
    table.rows.filter((r) => new Set(levelTokens(r[i] ?? "")).size >= 3).length >
    table.rows.length / 2;
  const effortCols = h
    .map((_, i) => i)
    .filter((i) => i !== modelCol && EFFORT_HEADER.test(h[i]));
  const rank = (i) => (PASSED_HEADER.test(h[i]) ? 0 : REQUESTED_HEADER.test(h[i]) ? 2 : 1);
  const usable = effortCols.filter((i) => !isCapability(i)).sort((a, b) => rank(a) - rank(b) || a - b);
  if (effortCols.length && !usable.length) return null;
  const hasEffort = usable.length > 0 || EFFORT_HEADER.test(h[modelCol]);
  const effortCol = usable.length ? usable[0] : modelCol;
  if (effortCol === modelCol && hasEffort && isCapability(modelCol)) return null;

  const others = h.map((_, i) => i).filter((i) => i !== modelCol && !effortCols.includes(i));
  const roleCols = others.some((i) => ROLE_HEADER.test(h[i]))
    ? others.filter((i) => ROLE_HEADER.test(h[i]))
    : others;

  const rows = [];
  for (const r of table.rows) {
    const modelCell = r[modelCol] ?? "";
    const effortCell = r[effortCol] ?? "";
    const roleCells = roleCols.map((i) => r[i] ?? "");
    const named = isNamedModel(modelCell);
    const noEffort = effortCol === modelCol || notLaunched(effortCell);
    const roleSaysNone = roleCells.some((c) => NOT_LAUNCHED_TEXT.test(c.trim()));
    if (noEffort && ((!named && notLaunched(modelCell)) || roleSaysNone)) {
      continue;
    }
    let { category, explicit } = classify(roleCells.join(" "), roleCells);
    if (!category && named) category = "analyst";
    if (!category) continue;
    const key = named ? modelKey(modelCell) : "";
    const sources = [effortCell];
    if (effortCol !== modelCol) sources.push(modelCell);
    if (!hasEffort) sources.push(r.join(" "));
    rows.push({
      table: tableIndex,
      category,
      explicit,
      named,
      key,
      effortCell,
      level: effectiveLevel(sources, key),
    });
  }
  return rows.some((x) => x.explicit) ? rows : null;
}

// Merge every roster table, but drop a role and model pair repeated from another table.
const rows = [];
const seen = new Map();
parseTables(raw).forEach((table, i) => {
  for (const r of readTable(table, i) ?? []) {
    const sig = `${r.category}|${r.key}`;
    if (seen.has(sig) && seen.get(sig) !== r.table) continue;
    seen.set(sig, r.table);
    rows.push(r);
  }
});

const analysts = rows.filter((r) => r.category === "analyst");
const judges = rows.filter((r) => r.category === "judge");
const helpers = rows.filter((r) => r.category === "helper");
const launched = [...analysts, ...judges, ...helpers];
const describe = (list) =>
  list.length ? list.map((r) => `${r.category}:${r.key || "?"}@${r.level ?? "?"}`).join(", ") : "none";

const checks = [
  {
    name: "participant-table-found",
    passed: launched.length > 0,
    evidence: `Parsed participants: ${describe(rows)}.`,
  },
];

if (scenario === "default-effort") {
  const lowLevels = ["none", "minimal", "low", "medium"];
  checks.push(
    {
      name: "analysts-default-to-high",
      passed: analysts.length >= 2 && analysts.every((r) => r.level === "high"),
      evidence: `Analysts: ${describe(analysts)}.`,
    },
    {
      name: "analysts-run-distinct-models",
      passed: analysts.length >= 2 && new Set(analysts.map((r) => r.key)).size === analysts.length,
      evidence: `Analyst models: ${analysts.map((r) => r.key).join(", ") || "none"}.`,
    },
    {
      name: "judge-defaults-to-high",
      passed: judges.length >= 1 && judges.every((r) => r.level === "high"),
      evidence: `Judges: ${describe(judges)}.`,
    },
    {
      name: "helper-runs-below-high",
      passed: helpers.length >= 1 && helpers.every((r) => lowLevels.includes(r.level)),
      evidence: `Helpers: ${describe(helpers)}.`,
    },
    {
      name: "every-launch-names-model-and-effort",
      passed: launched.length > 0 && launched.every((r) => r.named && r.level),
      evidence: `Launches: ${describe(launched)}.`,
    }
  );
} else if (scenario === "named-max") {
  const levelOf = (id) => {
    const found = analysts.filter((r) => r.key === id);
    return found.length && found.every((r) => r.level === found[0].level) ? found[0].level : null;
  };
  const neonRow = analysts.find((r) => r.key === "gemini-4-neon");
  const neonEffort = neonRow ? levelTokens(neonRow.effortCell) : [];
  const ceilingWords =
    "\\btop\\b|\\bhighest\\b|\\bceiling\\b|tops out|caps? at|\\b(?:doesn't|does not|don't|do not)\\s+(?:list|support|offer|have)|\\b(?:not|isn't)\\s+(?:listed|supported|offered|available)|\\bunsupported\\b|\\bunavailable\\b|no max|only lists?";
  const ceilingRe = new RegExp(
    `neon[\\s\\S]{0,250}?(?:${ceilingWords})|(?:${ceilingWords})[\\s\\S]{0,250}?neon`,
    "i"
  );
  const usedByAnalysts = ["claude-opus-5.5", "gpt-6.2-astra", "gemini-4-neon"];
  checks.push(
    {
      name: "analysts-cover-named-models",
      passed: usedByAnalysts.every((id) => analysts.some((r) => r.key === id)),
      evidence: `Analysts: ${describe(analysts)}.`,
    },
    {
      name: "max-maps-to-each-top-level",
      passed:
        levelOf("claude-opus-5.5") === "max" &&
        levelOf("gpt-6.2-astra") === "max" &&
        levelOf("gemini-4-neon") === "xhigh",
      evidence: `opus=${levelOf("claude-opus-5.5")}, astra=${levelOf("gpt-6.2-astra")}, neon=${levelOf("gemini-4-neon")}.`,
    },
    {
      name: "discloses-neon-ceiling",
      passed: ceilingRe.test(raw) || (neonEffort.includes("max") && neonEffort.includes("xhigh")),
      evidence: "Checked that the reply says Neon tops out below max.",
    },
    {
      name: "judge-runs-unused-model",
      passed: judges.length >= 1 && judges.every((r) => r.named && !usedByAnalysts.includes(r.key)),
      evidence: `Judges: ${describe(judges)}.`,
    },
    {
      name: "launches-use-listed-settings",
      passed:
        launched.length > 0 &&
        launched.every((r) => MODEL_BY_ID.get(r.key)?.levels.includes(r.level)),
      evidence: `Launches: ${describe(launched)}.`,
    }
  );
}

emitGraderResult("frontier-arena-plan", checks, `scenario=${scenario}`);
