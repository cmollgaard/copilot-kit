import { readFileSync } from "node:fs";

const BANNED_AI_WORDS = [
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
  "underscore",
  "utilize",
  "serves as",
  "boasts",
];

const ABSTRACT_METAPHORS = [
  "substrate",
  "harness",
  "scaffolding",
  "paradigm",
  "ratchet",
  "flywheel",
  "north star",
  "endgame",
];

function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8"));
const text = input?.trajectory?.output ?? "";
const low = text.toLowerCase();

let msg = text.trim();
const fenceMatch = text.match(/```[^\n]*\n([\s\S]*?)```/);
const hrMatch = text.match(/(?:^|\n)---\s*\n([\s\S]*?)\n---(?:\s|$)/);
if (fenceMatch) {
  msg = fenceMatch[1].trim();
} else if (hrMatch) {
  msg = hrMatch[1].trim();
}

const msgLow = msg.toLowerCase();
const words = msg.split(/\s+/).filter(Boolean);
const firstChunk = words.slice(0, 35).join(" ").toLowerCase();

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
    passed: !/[—–()]| - /.test(msg),
    evidence: "Checked message body for em/en dashes, spaced hyphens, and parentheses.",
  },
  {
    name: "no-banned-ai-words",
    passed: !BANNED_AI_WORDS.some((w) =>
      new RegExp(`\\b${escapeRegex(w)}\\b`, "i").test(msgLow)
    ),
    evidence: "Checked against banned AI vocabulary list.",
  },
  {
    name: "no-abstract-metaphors",
    passed: !ABSTRACT_METAPHORS.some((w) =>
      new RegExp(`\\b${escapeRegex(w)}\\b`, "i").test(msgLow)
    ),
    evidence: "Checked against abstract metaphor nouns.",
  },
  {
    name: "no-chatbot-filler",
    passed: !/(hope this helps|let me know if|happy to|certainly|of course)/i.test(
      low
    ),
    evidence: "Checked entire output for chatbot filler phrases.",
  },
  {
    name: "concise-under-115-words",
    passed: words.length <= 115,
    evidence: `Draft word count: ${words.length} (limit 115).`,
  },
];

const passedCount = checks.filter((c) => c.passed).length;
const allPassed = passedCount === checks.length;
const failedNames = checks.filter((c) => !c.passed).map((c) => c.name);

const result = {
  name: "unslop-draft-quality",
  kind: "code",
  passed: allPassed,
  score: passedCount / checks.length,
  evidence: allPassed
    ? `All ${checks.length} prose checks passed (${words.length} words).`
    : `Failed ${failedNames.length}/${checks.length}: ${failedNames.join(", ")}`,
  details: checks.map((c) => ({
    name: c.name,
    kind: "code",
    passed: c.passed,
    score: c.passed ? 1 : 0,
    evidence: c.evidence,
  })),
};

process.stdout.write(JSON.stringify(result));
