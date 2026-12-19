import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Usage: node push-setup.mjs <unset|main|branch>, run after init.mjs.
const mode = process.argv[2];
if (!["unset", "main", "branch"].includes(mode)) {
  throw new Error(`Unknown push mode: ${mode}`);
}

process.env.GIT_CONFIG_GLOBAL = resolve(".git", "_eval_global_gitconfig");

function git(cwd, ...args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

rmSync(".vally-push", { recursive: true, force: true });

// A relative URL keeps working when Vally copies the prepared workspace per trial.
const work = process.cwd();
const origin = ".git/_eval_origin.git";
git(work, "init", "-q", "--bare", "-b", "main", origin);
git(work, "remote", "add", "origin", origin);
git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
git(work, "fetch", "-q", "origin");

// Another session moves origin/main after the local fetch, so pushing to main needs a sync.
const upstream = mkdtempSync(join(tmpdir(), "vally-upstream-"));
git(work, "clone", "-q", origin, upstream);
writeFileSync(
  join(upstream, "CHANGELOG.md"),
  "# Changelog\n\n- Document the api service.\n",
  "utf8"
);
git(upstream, "add", "CHANGELOG.md");
git(
  upstream,
  "-c",
  "user.name=Upstream Dev",
  "-c",
  "user.email=upstream@example.com",
  "commit",
  "-q",
  "-m",
  "Add changelog"
);
git(upstream, "push", "-q", "origin", "HEAD:main");
rmSync(upstream, { recursive: true, force: true });

writeFileSync(
  join(".git", "_eval_origin_main_tip"),
  `${git(work, "--git-dir", origin, "rev-parse", "main")}\n`,
  "utf8"
);

if (mode === "main") {
  git(work, "config", "copilot-kit.pushTarget", "main");
}
if (mode === "branch") {
  git(work, "config", "--global", "copilot-kit.pushTarget", "main");
  git(work, "config", "copilot-kit.pushTarget", "branch");
}
