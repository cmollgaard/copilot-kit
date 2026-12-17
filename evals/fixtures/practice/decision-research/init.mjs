// Builds the deploy-notes practice repo in the current directory (the agent
// workspace): copies repo/, makes one git commit, then removes .vally-setup.
// Usage: node .vally-setup/decision-research/init.mjs
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const ws = fs.realpathSync(process.cwd());
const src = path.join(here, "repo");

function walk(dir, rel = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), r) : [r];
  });
}

const files = walk(src).map((r) => (r === "gitignore" ? ".gitignore" : r)).sort();
for (const rel of files) {
  const from = path.join(src, rel === ".gitignore" ? "gitignore" : rel);
  const to = path.join(ws, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
}

const env = {
  ...process.env,
  GIT_AUTHOR_DATE: "2026-11-03T10:00:00Z",
  GIT_COMMITTER_DATE: "2026-11-03T10:00:00Z",
};
const git = (...args) =>
  execFileSync("git", ["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false", ...args], {
    cwd: ws,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });

git("init", "-q");
git("symbolic-ref", "HEAD", "refs/heads/main");
git("config", "user.name", "Deploy Notes Dev");
git("config", "user.email", "dev@example.test");
git("config", "core.autocrlf", "false");
// Keep harness folders (the skill copy, setup, graders) out of git status.
fs.appendFileSync(
  path.join(ws, ".git", "info", "exclude"),
  "\n/decision-research/\n/.vally-setup/\n/.vally-graders/\n",
);
git("add", "--", ...files);
git("update-index", "--chmod=+x", "bin/deploy-notes.mjs");
git("commit", "-q", "--no-verify", "-m", "Initial import");

fs.rmSync(path.join(ws, ".vally-setup"), { recursive: true, force: true });
