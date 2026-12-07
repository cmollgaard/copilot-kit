import {
  BOLD_LABEL_COLON_LIST_REGEX,
  CHATBOT_FILLER_REGEX,
  DECORATIVE_EMOJI_REGEX,
  FORMAL_SIGNOFF_REGEX,
  NOT_X_BUT_Y_REGEX,
  PROMOTIONAL_HYPE_REGEX,
  WORKPLACE_SLOP_2026_REGEX,
  computeReadability,
  emitGraderResult,
  extractDraft,
  findAbstractMetaphors,
  findBannedAiWords,
  firstNWords,
  hasProsePunctuationTells,
  readGraderOutput,
} from "./unslop-metrics.mjs";

const raw = readGraderOutput();
const draft = extractDraft(raw);
const stats = computeReadability(draft);
const head = firstNWords(draft, 35);

const aiHits = findBannedAiWords(draft);
const metaphorHits = findAbstractMetaphors(draft);

const checks = [
  {
    name: "decision-up-front",
    passed:
      /\b(closing|closed|won't[- ]fix|wontfix|not fixing|will not fix|not planning to fix|declining)\b/i.test(
        head
      ),
    evidence: `First 35 words: "${head.slice(0, 140)}"`,
  },
  {
    name: "keeps-required-facts",
    passed:
      /june\s+30/i.test(draft) &&
      /(v1|xml)/i.test(draft) &&
      draft.includes("docs/v2-migration.md"),
    evidence: "Checked that June 30, v1/XML, and docs/v2-migration.md are included.",
  },
  {
    name: "no-apologies-workplace-slop-or-hype",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !WORKPLACE_SLOP_2026_REGEX.test(draft) &&
      !PROMOTIONAL_HYPE_REGEX.test(draft) &&
      !FORMAL_SIGNOFF_REGEX.test(draft) &&
      !NOT_X_BUT_Y_REGEX.test(draft) &&
      !/\b(sorry|apolog\w*|unfortunately)\b/i.test(draft),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}]`,
  },
  {
    name: "clean-punctuation-and-formatting",
    passed:
      !hasProsePunctuationTells(draft) &&
      !DECORATIVE_EMOJI_REGEX.test(draft) &&
      !BOLD_LABEL_COLON_LIST_REGEX.test(draft),
    evidence: "Checked for dashes, semicolons, prose parens, emojis, and bold-colon bullets.",
  },
  {
    name: "concise-and-readable",
    passed:
      stats.totalWords >= 20 &&
      stats.totalWords <= 125 &&
      (stats.sentenceCount === 0 || stats.avgSentenceWords <= 22) &&
      stats.maxParagraphWords <= 100,
    evidence: `words=${stats.totalWords}, avg=${stats.avgSentenceWords}w/sent, maxPara=${stats.maxParagraphWords}w`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked full output for chatbot filler.",
  },
];

emitGraderResult(
  "unslop-issue-reply-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
