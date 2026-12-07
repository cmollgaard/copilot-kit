import { readFileSync } from "node:fs";

export const BANNED_AI_WORDS = [
  "crucial",
  "delve",
  "enhance",
  "ensure",
  "facilitate",
  "fostering",
  "landscape",
  "leverage",
  "leveraging",
  "pivotal",
  "showcase",
  "tapestry",
  "underscore",
  "utilize",
  "utilizing",
  "serves as",
  "stands as",
  "boasts",
];

export const ABSTRACT_METAPHORS = [
  "substrate",
  "harness",
  "scaffolding",
  "paradigm",
  "ratchet",
  "flywheel",
  "north star",
  "endgame",
];

export const PROMOTIONAL_HYPE_REGEX =
  /\b(excited to|thrilled to|delighted to|proud to announce|game-?chang(er|ing)|blazing(ly)? fast|seamless(ly)?|dramatically (improv\w*|reduc\w*|cut\w*|faster)|revolutionary|supercharg\w*|cutting-?edge|world-?class|robust)\b/i;

export const WORKPLACE_SLOP_2026_REGEX =
  /\b(apologize|apologies for|sorry for the delay|sorry for (?:any |the )?inconvenience|regret to inform|reach out|reaching out|circle back|circling back|touch base|touching base|just checking in|hope this (?:email |note |message )?finds you|do not hesitate|don't hesitate)\b/i;

export const FORMAL_SIGNOFF_REGEX =
  /^\s*(?:best regards|warm regards|kind regards|sincerely|warmly),?\s*$/im;

export const NOT_X_BUT_Y_REGEX = /\bnot (?:just|only|merely)\b[^.!?\n]{1,80}\bbut\b/i;

export const CHATBOT_FILLER_REGEX =
  /(hope this helps|happy to help|certainly!?|of course!?|feel free to reach out|let me know if you(?:'d| would)? (?:like|want) (?:me to |any )?(?:adjust|tweak|change|revise|edit|anything else|more help))/i;

export const DECORATIVE_EMOJI_REGEX = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

export const BOLD_LABEL_COLON_LIST_REGEX =
  /^\s*(?:[-*]|\d+\.)\s+\*\*[^*\n]{2,45}:\*\*/m;

const PASSIVE_REGEX =
  /\b(?:is|are|was|were|be|been|being)\s+(?:[a-z]+ly\s+)?(?:[a-z]{3,}ed|done|made|built|sent|given|taken|seen|shown|written|cut|held|kept|left|lost|paid|said|sold|told|found|brought|bought|caught|taught|thought|chosen|broken|spoken|driven|forgotten|hidden|known|proven|stolen|thrown)\b/i;

export function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function readGraderOutput() {
  const input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8"));
  return input?.trajectory?.output ?? "";
}

export function extractDraft(rawText) {
  const trimmed = rawText.trim();
  const quadFence = rawText.match(/````[^\n]*\n([\s\S]*?)````/);
  if (quadFence) return quadFence[1].trim();
  const fenceMatch = rawText.match(/```[^\n]*\n([\s\S]*?)```/);
  if (fenceMatch) return fenceMatch[1].trim();
  const hrMatch = rawText.match(/(?:^|\n)---\s*\n([\s\S]*?)\n---(?:\s|$)/);
  if (hrMatch) return hrMatch[1].trim();
  // Strip a trailing assistant editor note placed after a single horizontal rule.
  const trailingRule = trimmed.match(/^([\s\S]+?)\n---\s*\n([\s\S]+)$/);
  if (trailingRule && trailingRule[1].trim().length > trailingRule[2].trim().length * 2) {
    return trailingRule[1].trim();
  }
  return trimmed;
}

// Remove code blocks, inline code spans, bare method-call signatures like foo(),
// and markdown link destinations so prose punctuation checks do not false-positive
// on code identifiers or hyperlinks.
export function stripCodeAndLinkUrls(text) {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " CODE ")
    .replace(/\b[A-Za-z_][A-Za-z0-9_.]*\(\)/g, " FUNC ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}

export function extractProseForReadability(text) {
  const withoutCodeAndUrls = stripCodeAndLinkUrls(text);
  return withoutCodeAndUrls
    .split(/\r?\n/)
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (/^\|.*\|$/.test(t)) return false;
      if (/^#{1,6}\s+/.test(t)) return false;
      return true;
    })
    .map((line) =>
      line
        .replace(/^\s*(?:[-*+]\s+|\d+\.\s+)/, "")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
    )
    .join("\n");
}

export function countWords(text) {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .split(/\s+/)
    .filter((tok) => /[a-z0-9]/i.test(tok)).length;
}

export function computeReadability(text) {
  const prose = extractProseForReadability(text);
  const paragraphs = prose
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);

  const paragraphWordCounts = paragraphs.map((p) => countWords(p));
  const maxParagraphWords =
    paragraphWordCounts.length > 0 ? Math.max(...paragraphWordCounts) : 0;

  const sentences = [];
  for (const para of paragraphs) {
    const lines = para
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (const line of lines) {
      const parts = line
        .split(/(?<=[.!?])(?:\s+|$)/)
        .map((s) => s.trim())
        .filter((s) => countWords(s) >= 2);
      sentences.push(...parts);
    }
  }

  const sentenceWordCounts = sentences.map((s) => countWords(s));
  const avgSentenceWords =
    sentenceWordCounts.length > 0
      ? sentenceWordCounts.reduce((a, b) => a + b, 0) / sentenceWordCounts.length
      : 0;

  const passiveCount = sentences.filter((s) => PASSIVE_REGEX.test(s)).length;
  const passiveRatio = sentences.length > 0 ? passiveCount / sentences.length : 0;

  return {
    totalWords: countWords(text),
    paragraphCount: paragraphs.length,
    maxParagraphWords,
    sentenceCount: sentences.length,
    avgSentenceWords: Number(avgSentenceWords.toFixed(1)),
    passiveCount,
    passiveRatio: Number(passiveRatio.toFixed(2)),
  };
}

export function findBannedAiWords(text) {
  const low = text.toLowerCase();
  return BANNED_AI_WORDS.filter((w) =>
    new RegExp(`\\b${escapeRegex(w)}\\b`, "i").test(low)
  );
}

export function findAbstractMetaphors(text) {
  const low = text.toLowerCase();
  return ABSTRACT_METAPHORS.filter((w) =>
    new RegExp(`\\b${escapeRegex(w)}\\b`, "i").test(low)
  );
}

export function hasProsePunctuationTells(text) {
  const proseOnly = stripCodeAndLinkUrls(text);
  return /[—–;()]| - /.test(proseOnly);
}

export function hasMarkdownTable(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (let i = 0; i < lines.length - 1; i++) {
    const header = lines[i];
    const sep = lines[i + 1];
    if (
      header.includes("|") &&
      /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(sep)
    ) {
      return true;
    }
  }
  return false;
}

export function hasTitleCaseHeading(text) {
  const headings = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^#{1,6}\s+/.test(l))
    .map((l) => l.replace(/^#{1,6}\s+/, "").trim());

  const minor = new Set([
    "a",
    "an",
    "and",
    "as",
    "at",
    "by",
    "for",
    "from",
    "in",
    "of",
    "on",
    "or",
    "the",
    "to",
    "with",
  ]);

  for (const h of headings) {
    const words = h
      .replace(/`[^`]+`/g, "")
      .split(/\s+/)
      .filter((w) => /^[A-Za-z][a-z]+$/.test(w));
    if (words.length < 3) continue;
    const afterFirst = words.slice(1).filter((w) => !minor.has(w.toLowerCase()));
    if (afterFirst.length >= 2 && afterFirst.every((w) => /^[A-Z][a-z]+$/.test(w))) {
      return h;
    }
  }
  return null;
}

export function firstNWords(text, n) {
  return stripCodeAndLinkUrls(text)
    .replace(/^#{1,6}\s+/gm, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, n)
    .join(" ")
    .toLowerCase();
}

export function emitGraderResult(name, checks, summaryNote = "") {
  const passedCount = checks.filter((c) => c.passed).length;
  const allPassed = passedCount === checks.length;
  const failedNames = checks.filter((c) => !c.passed).map((c) => c.name);
  const suffix = summaryNote ? ` (${summaryNote})` : "";

  process.stdout.write(
    JSON.stringify({
      name,
      kind: "code",
      passed: allPassed,
      score: passedCount / checks.length,
      evidence: allPassed
        ? `All ${checks.length} checks passed${suffix}.`
        : `Failed ${failedNames.length}/${checks.length}: ${failedNames.join(", ")}${suffix}`,
      details: checks.map((c) => ({
        name: c.name,
        kind: "code",
        passed: c.passed,
        score: c.passed ? 1 : 0,
        evidence: c.evidence,
      })),
    })
  );
}
