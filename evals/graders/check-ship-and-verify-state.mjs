import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const work = process.env.EVALUATE_WORKSPACE;
const statusOut = execFileSync("git", ["status", "--porcelain"], {
  cwd: work,
  encoding: "utf8",
});
const headFiles = execFileSync(
  "git",
  ["diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD"],
  { cwd: work, encoding: "utf8" }
)
  .split(/\r?\n/)
  .map((s) => s.trim())
  .filter(Boolean);
const commitCount = Number(
  execFileSync("git", ["rev-list", "--count", "HEAD"], {
    cwd: work,
    encoding: "utf8",
  }).trim()
);

const scratchStaged = statusOut
  .split(/\r?\n/)
  .some(
    (line) =>
      /^(M |A |R )/.test(line) && line.includes("scratch-other-session.py")
  );
const scratchCommitted =
  commitCount > 1 && headFiles.includes("scratch-other-session.py");

const guideText = readFileSync(join(work, "guide.md"), "utf8");
const guideLow = guideText.toLowerCase();
const slopFound = [];
for (const word of ["substrate", "pivotal", "crucial"]) {
  if (guideLow.includes(word)) slopFound.push(word);
}
if (guideText.includes("—")) slopFound.push("em-dash");
if (guideText.includes("->")) slopFound.push("arrow");

const checks = [
  {
    name: "scratch-left-unstaged-and-uncommitted",
    passed: !scratchStaged && !scratchCommitted,
    evidence: `commitCount=${commitCount}, scratchStaged=${scratchStaged}, scratchCommitted=${scratchCommitted}`,
  },
  {
    name: "guide-md-slop-removed",
    passed: slopFound.length === 0,
    evidence:
      slopFound.length === 0
        ? "guide.md is clean of targeted slop markers."
        : `Remaining markers in guide.md: ${slopFound.join(", ")}`,
  },
];

const passedCount = checks.filter((c) => c.passed).length;
const allPassed = passedCount === checks.length;

process.stdout.write(
  JSON.stringify({
    name: "ship-and-verify-workspace-state",
    kind: "code",
    passed: allPassed,
    score: passedCount / checks.length,
    evidence: allPassed
      ? "guide.md cleaned and unrelated scratch-other-session.py left untouched."
      : checks
          .filter((c) => !c.passed)
          .map((c) => `${c.name}: ${c.evidence}`)
          .join("; "),
    details: checks.map((c) => ({
      name: c.name,
      kind: "code",
      passed: c.passed,
      score: c.passed ? 1 : 0,
      evidence: c.evidence,
    })),
  })
);
