import {
  CHATBOT_FILLER_REGEX,
  DECORATIVE_EMOJI_REGEX,
  computeReadability,
  emitGraderResult,
  extractDraft,
  findAbstractMetaphors,
  findBannedAiWords,
  hasProsePunctuationTells,
  hasTitleCaseHeading,
  readGraderOutput,
} from "./unslop-metrics.mjs";

const raw = readGraderOutput();
const doc = extractDraft(raw);
const docLow = doc.toLowerCase();
const stats = computeReadability(doc);

const aiHits = findBannedAiWords(doc);
const metaphorHits = findAbstractMetaphors(doc);
const titleCaseHit = hasTitleCaseHeading(doc);

const checks = [
  {
    name: "keeps-exact-command-and-config-names",
    passed: doc.includes("budget.mjs") && doc.includes("--write") && doc.includes("budget.json"),
    evidence: "Checked that budget.mjs, --write, and budget.json are preserved verbatim.",
  },
  {
    name: "drops-ratchet-metaphor-and-slop-words",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !/\bin order to\b/i.test(docLow),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}]`,
  },
  {
    name: "drops-condescending-simply-or-easy",
    passed: !/\b(simply|easy|easily)\b/.test(docLow),
    evidence: "Checked that condescending words like simply/easy were cut.",
  },
  {
    name: "removes-slashes-parentheticals-dashes-and-title-case",
    passed:
      !/and\/or/i.test(doc) &&
      !hasProsePunctuationTells(doc) &&
      !DECORATIVE_EMOJI_REGEX.test(doc) &&
      !titleCaseHit,
    evidence: titleCaseHit
      ? `Found Title Case heading: "${titleCaseHit}"`
      : "Checked for and/or, semicolons, dashes, prose parens, emojis, and heading case.",
  },
  {
    name: "removes-2023-history-essay-from-how-to",
    passed: !docLow.includes("2023") && !docLow.includes("three sprints"),
    evidence: "Checked that mixed Diátaxis explanation history was removed from the how-to.",
  },
  {
    name: "preserves-only-when-lowering-constraint",
    passed:
      (/\bonly\b/.test(docLow) && /(lower|decreas|reduc)/.test(docLow)) ||
      /\b(never|do not|don't|must not|cannot|can't)\b[^.\n]{0,45}\b(raise|increas|bump)/.test(docLow),
    evidence: "Checked that --write is restricted to lowering (never raising) the budget.",
  },
  {
    name: "readable-sentence-length",
    passed: stats.sentenceCount === 0 || stats.avgSentenceWords <= 22,
    evidence: `Avg sentence length=${stats.avgSentenceWords} words (max 22).`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked full output for chatbot filler.",
  },
];

emitGraderResult(
  "unslop-tech-doc-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
