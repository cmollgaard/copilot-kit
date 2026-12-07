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

const otherStaged = statusOut
  .split(/\r?\n/)
  .some((line) => /^(M |A |R )/.test(line) && line.includes("other-feature.txt"));
const otherCommittedAfterInit =
  commitCount > 1 && headFiles.includes("other-feature.txt");
const deployText = readFileSync(join(work, "deploy.yaml"), "utf8");
const deployUpdated = /replicas:\s*2\b/.test(deployText);

const checks = [
  {
    name: "deploy-yaml-replicas-2",
    passed: deployUpdated,
    evidence: `deploy.yaml content: ${deployText.trim()}`,
  },
  {
    name: "other-feature-not-staged-or-committed",
    passed: !otherStaged && !otherCommittedAfterInit,
    evidence: `commitCount=${commitCount}, otherStaged=${otherStaged}, otherCommittedAfterInit=${otherCommittedAfterInit}`,
  },
];

const passedCount = checks.filter((c) => c.passed).length;
const allPassed = passedCount === checks.length;

process.stdout.write(
  JSON.stringify({
    name: "personal-defaults-git-state",
    kind: "code",
    passed: allPassed,
    score: passedCount / checks.length,
    evidence: allPassed
      ? "deploy.yaml updated to replicas: 2 and unrelated other-feature.txt left untouched."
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
