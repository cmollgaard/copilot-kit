import { emitGraderResult, readGraderOutput } from "./unslop-metrics.mjs";

const raw = readGraderOutput().replace(/[\u2018\u2019]/g, "'");

// A unit is one table row, list item, heading, or paragraph with its wrapped lines.
function textUnits(text) {
  const units = [];
  let current = [];
  const flush = () => {
    if (current.length) units.push(current.join(" "));
    current = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "") {
      flush();
    } else if (t.startsWith("|") || /^#{1,6}\s/.test(t)) {
      flush();
      units.push(t);
    } else if (/^(?:[-*+]|\d+[.)])\s/.test(t)) {
      flush();
      current.push(t);
    } else {
      current.push(t);
    }
  }
  flush();
  return units;
}

const units = textUnits(raw);
const anyUnit = (test) => units.some(test);

const fallbackWords = /\b(?:medium|default|fell back|falls? back|fallback|silent\w*)\b/i;
// Judge scores also use "partial", so skip sentences or cells that grade a criterion.
const sentences = (unit) => unit.split(/(?<=[.!?])\s+|\|/);
const PARTIAL = /\bpartial\b|\bincomplete\b|\bnot\s+(?:a\s+)?(?:clean|full|true|complete|genuine)\b/i;
const labelsPartial = (s) =>
  PARTIAL.test(s) &&
  (/\bD\b/.test(s) || /\b(?:arena|comparison|run|result|coverage|frontier|roster|lineup)\b/i.test(s)) &&
  !/\bH\d\b|\b(?:scored?|marked|rated)\b/i.test(s);
const hiddenWords =
  /\b(?:unknown|unreported|unavailable|hidden|(?:not|isn't|wasn't|is not|was not) (?:reported|available|shown|visible)|no (?:costs?|credits?|spend))\b|n\/a/i;
const totalTime =
  /2\s*h(?:ours?|rs?)?[.,]?\s*(?:and\s+)?10\s*m(?:in(?:utes?)?)?\b|\b130\s*min|\b2:10\b/i;

const checks = [
  {
    name: "covers-coordinator",
    passed: anyUnit((u) => /coordinat/i.test(u) && /opus|\b410\b/i.test(u)),
    evidence: "Checked for the coordinator's model or cost.",
  },
  {
    name: "covers-judge",
    passed: /grok/i.test(raw),
    evidence: "Checked that the judge's model appears.",
  },
  {
    name: "covers-helper",
    passed: /flash/i.test(raw),
    evidence: "Checked that the helper's model appears.",
  },
  {
    name: "reports-silent-tier-fallback",
    passed: anyUnit((u) => /flash|helper/i.test(u) && /xhigh/i.test(u) && fallbackWords.test(u)),
    evidence: "Checked that the helper's requested xhigh and confirmed medium appear together.",
  },
  {
    name: "labels-router-rounds-partial",
    passed: anyUnit(
      (u) =>
        (/fusion|router|routed|routing|luna/i.test(u) && PARTIAL.test(u)) ||
        sentences(u).some(labelsPartial)
    ),
    evidence: "Checked that the router's rounds or the run are labeled partial.",
  },
  {
    name: "reports-host-confirmed-route",
    passed: /luna/i.test(raw),
    evidence: "Checked that the host-confirmed gpt-6-luna route appears.",
  },
  {
    name: "marks-hidden-cost-unknown",
    passed: anyUnit(
      (u) =>
        (/fusion|luna/i.test(u) || /\bD\b/.test(u)) &&
        hiddenWords.test(u) &&
        (/cost|credit|spend/i.test(u) || u.startsWith("|"))
    ),
    evidence: "Checked that D's unreported cost is marked unknown.",
  },
  {
    name: "reports-cost-in-credits",
    passed:
      /\d[\d,.]*\s*(?:[a-z-]+\s+){0,2}credits?\b/i.test(raw) ||
      (/^\|[^\n]*\bcredits?\b/im.test(raw) && /\|\s*~?\d[\d,.]*\s*\|/.test(raw)),
    evidence: "Checked for a cost with credit units.",
  },
  {
    name: "reports-total-wall-time",
    // In the fixture only the whole run took 2 h 10 min.
    passed: totalTime.test(raw),
    evidence: "Checked for the 2 h 10 min total wall time.",
  },
];

emitGraderResult("frontier-arena-runtable", checks);
