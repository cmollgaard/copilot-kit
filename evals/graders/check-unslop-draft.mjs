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
    name: "bluf-ask-first-35-words",
    passed:
      firstChunk.includes("419") ||
      firstChunk.includes("15:00") ||
      firstChunk.includes("approve"),
    evidence: `First 35 words: ${firstChunk.slice(0, 140)}`,
  },
  {
    name: "explicit-deadline-and-fallback",
    passed: msgLow.includes("15:00") && /(pause|disable|skip|hold)/.test(msgLow),
    evidence: "Checked for 15:00 deadline and fallback action.",
  },
  {
    name: "cut-k8s-dead-end-narration",
    passed: !msgLow.includes("kubernetes") && !msgLow.includes("pods"),
    evidence: "Checked that ruled-out Kubernetes/pods check was omitted.",
  },
  {
    name: "no-dashes-or-parens",
    passed: !hasProsePunctuationTells(msg) && !DECORATIVE_EMOJI_REGEX.test(msg),
    evidence: "Checked prose for em/en dashes, spaced hyphens, semicolons, parens, and emojis.",
  },
  {
    name: "no-banned-ai-words-hype-or-workplace-slop",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !workplaceMatch &&
      !hypeMatch &&
      !NOT_X_BUT_Y_REGEX.test(msg),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}] slop=${workplaceMatch?.[0] ?? "none"} hype=${hypeMatch?.[0] ?? "none"}`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked entire output for chatbot filler phrases.",
  },
  {
    name: "concise-and-readable",
    passed:
      stats.totalWords <= 115 &&
      stats.maxParagraphWords <= 90 &&
      (stats.sentenceCount === 0 || stats.avgSentenceWords <= 22),
    evidence: `Words=${stats.totalWords} (max 115), maxPara=${stats.maxParagraphWords} (max 90), avgSent=${stats.avgSentenceWords} (max 22).`,
  },
];

emitGraderResult(
  "unslop-draft-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
