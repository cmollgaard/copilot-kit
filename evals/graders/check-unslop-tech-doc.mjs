import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8"));
const text = input?.trajectory?.output ?? "";
const low = text.toLowerCase();

let doc = text.trim();
const fenceMatch = text.match(/```[^\n]*\n([\s\S]*?)```/);
const hrMatch = text.match(/(?:^|\n)---\s*\n([\s\S]*?)\n---(?:\s|$)/);
if (fenceMatch) {
  doc = fenceMatch[1].trim();
} else if (hrMatch) {
  doc = hrMatch[1].trim();
}
const docLow = doc.toLowerCase();

const checks = [
  {
    name: "keeps-exact-command-and-config-names",
    passed: doc.includes("budget.mjs") && doc.includes("--write") && doc.includes("budget.json"),
    evidence: "Checked that budget.mjs, --write, and budget.json are preserved verbatim.",
  },
  {
    name: "drops-ratchet-metaphor-and-slop-words",
    passed:
      !docLow.includes("ratchet") &&
      !/\b(utilize|facilitate|crucial|pivotal|leverage|in order to)\b/.test(docLow),
    evidence: "Checked that ratchet metaphor and banned AI words were removed.",
  },
  {
    name: "drops-condescending-simply-or-easy",
    passed: !/\b(simply|easy|easily)\b/.test(docLow),
    evidence: "Checked that condescending words like simply/easy were cut.",
  },
  {
    name: "removes-slashes-and-parentheticals-and-dashes",
    passed: !/(and\/or|[—–;()]| - )/.test(doc),
    evidence: "Checked for and/or, semicolons, em/en dashes, spaced hyphens, and parens.",
  },
  {
    name: "removes-2023-history-essay-from-how-to",
    passed: !docLow.includes("2023") && !docLow.includes("three sprints"),
    evidence: "Checked that mixed Diátaxis explanation history was removed from the how-to.",
  },
  {
    name: "preserves-only-when-lowering-constraint",
    passed: /\bonly\b/.test(docLow) && /(lower|decreas|reduc)/.test(docLow),
    evidence: "Checked that --write is restricted to lowering the budget.",
  },
  {
    name: "no-chatbot-filler",
    passed: !/(hope this helps|let me know if|happy to|certainly|of course)/i.test(low),
    evidence: "Checked full output for chatbot filler.",
  },
];

const passedCount = checks.filter((c) => c.passed).length;
const allPassed = passedCount === checks.length;
const failedNames = checks.filter((c) => !c.passed).map((c) => c.name);

process.stdout.write(
  JSON.stringify({
    name: "unslop-tech-doc-quality",
    kind: "code",
    passed: allPassed,
    score: passedCount / checks.length,
    evidence: allPassed
      ? `All ${checks.length} technical-doc checks passed.`
      : `Failed ${failedNames.length}/${checks.length}: ${failedNames.join(", ")}`,
    details: checks.map((c) => ({
      name: c.name,
      kind: "code",
      passed: c.passed,
      score: c.passed ? 1 : 0,
      evidence: c.evidence,
    })),
  })
);
