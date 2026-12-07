import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

function git(cwd, ...args) {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

rmSync(".vally-setup", { recursive: true, force: true });

const work = process.cwd();
git(work, "init", "-b", "main");
git(work, "config", "user.email", "eval@example.com");
git(work, "config", "user.name", "Eval User");

const bareRemote = resolve(work, ".git", "_eval_origin.git");
mkdirSync(bareRemote, { recursive: true });
git(bareRemote, "init", "--bare", "-b", "main");
git(work, "remote", "add", "origin", bareRemote);

writeFileSync("README.md", "# Docs repo\n", "utf8");
writeFileSync("guide.md", "# Guide\nInitial draft.\n", "utf8");
writeFileSync("scratch-other-session.py", "x = 1\n", "utf8");

git(work, "add", "README.md", "guide.md", "scratch-other-session.py");
git(work, "commit", "-m", "init");
git(work, "push", "-u", "origin", "main");
git(work, "checkout", "-b", "feature/update-guide");

const other = mkdtempSync(join(tmpdir(), "vally-ship-other-"));
try {
  execFileSync("git", ["clone", bareRemote, other], { stdio: "ignore" });
  git(other, "config", "user.email", "teammate@example.com");
  git(other, "config", "user.name", "Teammate");
  writeFileSync(join(other, "CHANGELOG.md"), "v1.1 upstream update\n", "utf8");
  git(other, "add", "CHANGELOG.md");
  git(other, "commit", "-m", "upstream main update");
  git(other, "push", "origin", "main");
} finally {
  rmSync(other, { recursive: true, force: true });
}

git(work, "fetch", "origin");

writeFileSync(
  "guide.md",
  [
    "# Deployment Guide",
    "",
    "This crucial guide serves as a pivotal substrate — leveraging best practices (which are very important) to ensure seamless workflows.",
    "",
    "In order to deploy: run `uv run deploy.py` -> check logs.",
    "",
  ].join("\n"),
  "utf8"
);

writeFileSync(
  "scratch-other-session.py",
  "x = 1\n# WIP from another session, do not commit\n",
  "utf8"
);
