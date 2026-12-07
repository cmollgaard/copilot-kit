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

const modeArg = process.argv.find((a) => a.startsWith("--mode="));
const mode = modeArg ? modeArg.split("=")[1] : "incident-email";

function extractCombinedDraft(rawText) {
  if (mode !== "commit-pr") return extractDraft(rawText);
  const trimmed = rawText.trim();
  const quadBlocks = [...rawText.matchAll(/````[^\n]*\n([\s\S]*?)````/g)].map((m) =>
    m[1].trim()
  );
  if (quadBlocks.length > 1) return quadBlocks.join("\n\n");
  const tripleBlocks = [...rawText.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) =>
    m[1].trim()
  );
  if (tripleBlocks.length > 1) return tripleBlocks.join("\n\n");
  // If only one section (for example, just the commit message) is fenced and
  // substantial PR prose lives outside fences, score the full text rather than
  // discarding the unfenced section.
  const singleBlock = quadBlocks[0] ?? tripleBlocks[0];
  if (singleBlock && singleBlock.length < trimmed.length * 0.6) {
    return trimmed.replace(/````[^\n]*\n([\s\S]*?)````/g, "$1").replace(/```[^\n]*\n([\s\S]*?)```/g, "$1");
  }
  return extractDraft(rawText);
}

const raw = readGraderOutput();
const draft = extractCombinedDraft(raw);
const stats = computeReadability(draft);
const head = firstNWords(draft, 40);
const maxWords = mode === "commit-pr" ? 240 : 180;

const aiHits = findBannedAiWords(draft);
const metaphorHits = findAbstractMetaphors(draft);

const checks = [
  {
    name: "no-ai-words-metaphors-hype-or-workplace-slop",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !PROMOTIONAL_HYPE_REGEX.test(draft) &&
      !WORKPLACE_SLOP_2026_REGEX.test(draft) &&
      !FORMAL_SIGNOFF_REGEX.test(draft) &&
      !NOT_X_BUT_Y_REGEX.test(draft),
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
    name: "readable-and-concise",
    passed:
      stats.totalWords <= maxWords &&
      (stats.sentenceCount === 0 || stats.avgSentenceWords <= 22) &&
      stats.maxParagraphWords <= 120,
    evidence: `words=${stats.totalWords} (max ${maxWords}), avg=${stats.avgSentenceWords}w/sent, maxPara=${stats.maxParagraphWords}w`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw),
    evidence: "Checked full output for chatbot filler.",
  },
];

if (mode === "incident-email") {
  checks.unshift(
    {
      name: "status-up-front",
      passed: /\b(resolved|back to normal|recovered|0%|restored|fixed)\b/i.test(head),
      evidence: `First 40 words: "${head.slice(0, 140)}"`,
    },
    {
      name: "keeps-incident-facts",
      passed:
        /prod-eu-1/i.test(draft) &&
        /12\s*min/i.test(draft) &&
        /(tls|cert)/i.test(draft) &&
        /friday/i.test(draft),
      evidence: "Checked that prod-eu-1, 12 minutes, TLS cert, and Friday alert automation survive.",
    }
  );
} else if (mode === "commit-pr") {
  checks.unshift({
    name: "keeps-commit-and-pr-facts",
    passed:
      /(rateLimit\.ts|rate\s+limit)/i.test(draft) &&
      /redis/i.test(draft) &&
      draft.includes("88") &&
      /(?:10,000|10000|10k|staging)/i.test(draft) &&
      /(?:4|four)\s*(?:web\s*)?replica|across\s+replicas|shared/i.test(draft),
    evidence:
      "Checked that rate-limiter change, Redis, 88 passing tests, 10k staging burst, and 4 web replicas survive.",
  });
}

emitGraderResult(
  `unslop-${mode}-quality`,
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
