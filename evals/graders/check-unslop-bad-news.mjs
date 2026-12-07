import {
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
  firstNWords,
  hasProsePunctuationTells,
  readGraderOutput,
} from "./unslop-metrics.mjs";

const raw = readGraderOutput();
const msg = extractDraft(raw);
const msgLow = msg.toLowerCase();
const firstChunk = firstNWords(msg, 35);
const stats = computeReadability(msg);

const aiHits = findBannedAiWords(msg);
const metaphorHits = findAbstractMetaphors(msg);
const workplaceMatch = msg.match(WORKPLACE_SLOP_2026_REGEX);
const hypeMatch = msg.match(PROMOTIONAL_HYPE_REGEX);

const checks = [
  {
    name: "verdict-in-first-35-words",
    passed:
      (firstChunk.includes("march 28") || firstChunk.includes("two weeks")) &&
      /(slip|delay|mov|push|shift)/.test(firstChunk),
    evidence: `First 35 words: ${firstChunk.slice(0, 160)}`,
  },
  {
    name: "explicit-options-deadline-default",
    passed:
      msgLow.includes("march 28") &&
      msgLow.includes("march 14") &&
      msgLow.includes("oidc") &&
      msgLow.includes("saml") &&
      msgLow.includes("wednesday") &&
      msgLow.includes("12:00"),
    evidence: "Checked for SAML/March 28, interim OIDC/March 14, and Wednesday 12:00 deadline.",
  },
  {
    name: "zero-workplace-slop-2026",
    passed: !workplaceMatch,
    evidence: workplaceMatch
      ? `Found workplace slop: "${workplaceMatch[0]}"`
      : "No reflexive apologies, reach out, circle back, or ritual filler.",
  },
  {
    name: "no-ai-words-hype-or-not-x-but-y",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !hypeMatch &&
      !NOT_X_BUT_Y_REGEX.test(msg),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}] hype=${hypeMatch?.[0] ?? "none"}`,
  },
  {
    name: "clean-prose-punctuation",
    passed: !hasProsePunctuationTells(msg) && !DECORATIVE_EMOJI_REGEX.test(msg),
    evidence: "Checked prose for em/en dashes, spaced hyphens, semicolons, parens, and emojis.",
  },
  {
    name: "concise-word-band-and-no-walls",
    passed: stats.totalWords <= 145 && stats.maxParagraphWords <= 100,
    evidence: `Words=${stats.totalWords} (max 145), maxPara=${stats.maxParagraphWords} (max 100).`,
  },
  {
    name: "readable-sentence-length",
    passed: stats.avgSentenceWords > 0 && stats.avgSentenceWords <= 22,
    evidence: `Avg sentence length=${stats.avgSentenceWords} words (max 22).`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked full output for chatbot filler.",
  },
];

emitGraderResult(
  "unslop-bad-news-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
