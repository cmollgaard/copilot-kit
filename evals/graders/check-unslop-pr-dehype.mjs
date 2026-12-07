import {
  BOLD_LABEL_COLON_LIST_REGEX,
  CHATBOT_FILLER_REGEX,
  DECORATIVE_EMOJI_REGEX,
  NOT_X_BUT_Y_REGEX,
  PROMOTIONAL_HYPE_REGEX,
  WORKPLACE_SLOP_2026_REGEX,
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
const workplaceMatch = doc.match(WORKPLACE_SLOP_2026_REGEX);
const hypeMatch = doc.match(PROMOTIONAL_HYPE_REGEX);
const titleCaseHit = hasTitleCaseHeading(doc);

const checks = [
  {
    name: "keeps-exact-symbols-and-metrics",
    passed:
      doc.includes("BatchLoader.fetchMany") &&
      doc.includes("src/cache/batchLoader.ts") &&
      doc.includes("--max-batch-size") &&
      doc.includes("scripts/warm-cache.mjs") &&
      /\b420\s*ms\b/i.test(doc) &&
      /\b85\s*ms\b/i.test(doc) &&
      doc.includes("benchmarks/2026-12-06-redis-pipeline.md"),
    evidence: "Checked exact code symbols, CLI flag, benchmark numbers, and log link.",
  },
  {
    name: "cuts-dead-end-narration",
    passed: !docLow.includes("memcached") && !docLow.includes("src/cache/store.ts"),
    evidence: "Checked that ruled-out in-memory Map and Memcached experiments were cut.",
  },
  {
    name: "cuts-hype-ai-words-and-metaphors",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !hypeMatch &&
      !workplaceMatch &&
      !NOT_X_BUT_Y_REGEX.test(doc),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}] hype=${hypeMatch?.[0] ?? "none"} slop=${workplaceMatch?.[0] ?? "none"}`,
  },
  {
    name: "clean-formatting-and-sentence-case-headings",
    passed:
      !hasProsePunctuationTells(doc) &&
      !DECORATIVE_EMOJI_REGEX.test(doc) &&
      !BOLD_LABEL_COLON_LIST_REGEX.test(doc) &&
      !titleCaseHit,
    evidence: titleCaseHit
      ? `Found Title Case heading: "${titleCaseHit}"`
      : "Checked dashes, parens, semicolons, emojis, bold-colon lists, and heading case.",
  },
  {
    name: "keeps-verification-commands",
    passed: doc.includes("npm test") && doc.includes("npm run lint") && doc.includes("142"),
    evidence: "Checked that npm test (142 passed) and npm run lint results were kept.",
  },
  {
    name: "concise-under-minute-briefing",
    passed:
      stats.totalWords <= 165 &&
      stats.maxParagraphWords <= 85 &&
      (stats.sentenceCount === 0 || stats.avgSentenceWords <= 22),
    evidence: `Words=${stats.totalWords} (max 165), maxPara=${stats.maxParagraphWords} (max 85), avgSent=${stats.avgSentenceWords} (max 22).`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked full output for chatbot filler.",
  },
];

emitGraderResult(
  "unslop-pr-dehype-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
