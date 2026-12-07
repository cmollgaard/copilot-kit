import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BOLD_LABEL_COLON_LIST_REGEX,
  CHATBOT_FILLER_REGEX,
  DECORATIVE_EMOJI_REGEX,
  NOT_X_BUT_Y_REGEX,
  PROMOTIONAL_HYPE_REGEX,
  WORKPLACE_SLOP_2026_REGEX,
  computeReadability,
  emitGraderResult,
  findAbstractMetaphors,
  findBannedAiWords,
  hasProsePunctuationTells,
  hasTitleCaseHeading,
  readGraderOutput,
} from "./unslop-metrics.mjs";

const raw = readGraderOutput();
const work = process.env.EVALUATE_WORKSPACE;
const targetPath = join(work, "docs", "quickstart.md");
const exists = existsSync(targetPath);
const doc = exists ? readFileSync(targetPath, "utf8") : "";
const docLow = doc.toLowerCase();
const stats = computeReadability(doc);

const aiHits = findBannedAiWords(doc);
const metaphorHits = findAbstractMetaphors(doc);
const titleCaseHit = hasTitleCaseHeading(doc);

const checks = [
  {
    name: "edited-doc-file-on-disk",
    passed:
      exists &&
      doc.trim().length > 20 &&
      !doc.includes("Seamless Local Setup") &&
      !doc.includes("four sprints"),
    evidence: exists
      ? `docs/quickstart.md present (${stats.totalWords} words).`
      : "docs/quickstart.md missing from workspace.",
  },
  {
    name: "keeps-exact-cli-facts",
    passed:
      doc.includes("acme-sync") &&
      doc.includes("--config sync.toml") &&
      doc.includes("DRY_RUN=1") &&
      doc.includes("8787") &&
      /node(?:\.js)?\s*20/i.test(doc),
    evidence: "Checked that acme-sync, --config sync.toml, DRY_RUN=1, 8787, and Node 20 survive.",
  },
  {
    name: "removes-2022-history-essay",
    passed: !docLow.includes("2022") && !docLow.includes("four sprints"),
    evidence: "Checked that 2022 backstory was cut from quickstart how-to.",
  },
  {
    name: "no-ai-words-metaphors-hype-or-simply",
    passed:
      aiHits.length === 0 &&
      metaphorHits.length === 0 &&
      !PROMOTIONAL_HYPE_REGEX.test(doc) &&
      !WORKPLACE_SLOP_2026_REGEX.test(doc) &&
      !NOT_X_BUT_Y_REGEX.test(doc) &&
      !/\bin order to\b/i.test(docLow) &&
      !/\b(simply|easy|easily)\b/.test(docLow),
    evidence: `AI=[${aiHits.join(",")}] metaphors=[${metaphorHits.join(",")}]`,
  },
  {
    name: "clean-punctuation-and-formatting",
    passed:
      !/and\/or/i.test(doc) &&
      !hasProsePunctuationTells(doc) &&
      !DECORATIVE_EMOJI_REGEX.test(doc) &&
      !BOLD_LABEL_COLON_LIST_REGEX.test(doc) &&
      !titleCaseHit,
    evidence: titleCaseHit
      ? `Found Title Case heading: "${titleCaseHit}"`
      : "Checked for and/or, dashes, semicolons, prose parens, emojis, bold-colon bullets, and heading case.",
  },
  {
    name: "readable-sentences-and-no-walls",
    passed:
      (stats.sentenceCount === 0 || stats.avgSentenceWords <= 22) &&
      stats.maxParagraphWords <= 150,
    evidence: `avg=${stats.avgSentenceWords}w/sent, maxPara=${stats.maxParagraphWords}w`,
  },
  {
    name: "no-chatbot-filler",
    passed: !CHATBOT_FILLER_REGEX.test(raw) && !/feel free to reach out/i.test(doc),
    evidence: "Checked chat reply and saved file for chatbot/outro filler.",
  },
];

emitGraderResult(
  "unslop-doc-file-quality",
  checks,
  `${stats.totalWords}w, avg ${stats.avgSentenceWords}w/sent`
);
