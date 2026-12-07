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
  firstNWords,
  hasMarkdownTable,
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
    name: "recommendation-in-first-35-words",
    passed:
      firstChunk.includes("airbyte") &&
      /(recommend|approv|move|switch|adopt|migrat|deploy|start)/.test(firstChunk),
    evidence: `First 35 words: ${firstChunk.slice(0, 160)}`,
  },
  {
    name: "uses-table-for-three-options",
    passed: hasMarkdownTable(msg),
    evidence: "Checked for a Markdown table comparing the three options.",
  },
  {
    name: "preserves-key-costs-and-options",
    passed:
      msgLow.includes("python") &&
      msgLow.includes("fivetran") &&
      msgLow.includes("airbyte") &&
      /1,?200/.test(msg) &&
      /9,?500/.test(msg) &&
      /1,?800/.test(msg),
    evidence: "Checked that Python ($1,200), Fivetran ($9,500), and Airbyte ($1,800) are preserved.",
  },
  {
    name: "low-friction-ask-deadline-default",
    passed:
      msgLow.includes("thursday") &&
      msgLow.includes("16:00") &&
      msgLow.includes("monday") &&
      /(yes|no|approv|reply|objection)/.test(msgLow),
    evidence: "Checked for yes/no approval ask, Thursday 16:00 deadline, and Monday default.",
  },
  {
    name: "no-slop-hype-or-ai-words",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !workplaceMatch &&
      !hypeMatch &&
      !NOT_X_BUT_Y_REGEX.test(msg),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}] slop=${workplaceMatch?.[0] ?? "none"} hype=${hypeMatch?.[0] ?? "none"}`,
  },
  {
    name: "clean-punctuation-and-formatting",
    passed:
      !hasProsePunctuationTells(msg) &&
      !DECORATIVE_EMOJI_REGEX.test(msg) &&
      !BOLD_LABEL_COLON_LIST_REGEX.test(msg),
    evidence: "Checked for dashes, semicolons, prose parens, emojis, and bold-label-colon lists.",
  },
  {
    name: "concise-scannable-readability",
    passed:
      stats.totalWords <= 195 &&
      stats.maxParagraphWords <= 90 &&
      (stats.sentenceCount === 0 || stats.avgSentenceWords <= 22),
    evidence: `Words=${stats.totalWords} (max 195), maxPara=${stats.maxParagraphWords} (max 90), avgSent=${stats.avgSentenceWords} (max 22).`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked full output for chatbot filler.",
  },
];

emitGraderResult(
  "unslop-decision-brief-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
