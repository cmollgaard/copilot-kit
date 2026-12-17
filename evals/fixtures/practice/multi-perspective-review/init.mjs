// Builds the acme-accounts repository with a feature branch under review.
// Run from the agent workspace: node .vally-setup/multi-perspective-review/init.mjs
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const ws = process.cwd();

const TEAM = { name: "Acme Accounts Team", email: "accounts@example.test" };
const DEV = { name: "Riley Chen", email: "riley@example.test" };

function git(args, extraEnv = {}) {
  return execFileSync("git", ["-c", "core.hooksPath=.git/hooks", ...args], {
    cwd: ws,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...extraEnv },
  });
}

// Copies fixture files with LF endings so the repository is the same on every checkout.
function place(tree, files) {
  for (const entry of files) {
    const [src, dest] = Array.isArray(entry) ? entry : [entry, entry];
    const target = join(ws, dest);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, readFileSync(join(here, tree, src), "utf8").replace(/\r\n/g, "\n"));
  }
}

function commit(tree, files, author, date, subject, body = "") {
  place(tree, files);
  git(["add", "--", ...files.map((entry) => (Array.isArray(entry) ? entry[1] : entry))]);
  const message = body ? `${subject}\n\n${body}` : subject;
  git(["commit", "--no-verify", "-q", "-m", message], {
    GIT_AUTHOR_NAME: author.name,
    GIT_AUTHOR_EMAIL: author.email,
    GIT_COMMITTER_NAME: author.name,
    GIT_COMMITTER_EMAIL: author.email,
    GIT_AUTHOR_DATE: date,
    GIT_COMMITTER_DATE: date,
  });
}

git(["init", "-q", "-b", "main"]);
for (const [key, value] of [
  ["user.name", TEAM.name],
  ["user.email", TEAM.email],
  ["core.autocrlf", "false"],
  ["core.hooksPath", ".git/hooks"],
  ["commit.gpgsign", "false"],
]) {
  git(["config", "--local", key, value]);
}
appendFileSync(join(ws, ".git", "info", "exclude"), "/.vally-setup/\n/.vally-graders/\n/multi-perspective-review/\n");

commit(
  "main",
  [
    "package.json",
    ["gitignore.txt", ".gitignore"],
    "README.md",
    "CHANGELOG.md",
    "config/default.json",
    "config/production.json",
    "src/config.js",
    "src/users.js",
    "src/sessions.js",
    "src/http-util.js",
    "src/app.js",
    "src/main.js",
    "data/users.json",
    "test/app.test.js",
    "deploy/nginx/accounts.conf",
  ],
  TEAM,
  "2026-11-03T10:00:00+01:00",
  "Import acme-accounts 1.4.0",
);
commit("main", ["docs/architecture.md"], TEAM, "2026-11-10T14:30:00+01:00", "Add architecture notes");

git(["checkout", "-q", "-b", "feature/login-throttle"]);
commit(
  "pr",
  ["docs/design/login-throttling.md"],
  DEV,
  "2026-11-24T09:15:00+01:00",
  "Add login throttling design (ACC-198)",
  "Goal: slow down online password guessing and credential stuffing against\nPOST /login without locking legitimate customers out.",
);
commit("pr", ["config/default.json"], DEV, "2026-11-25T11:02:00+01:00", "Add loginThrottle settings");
commit(
  "pr",
  ["src/client-ip.js", "test/client-ip.test.js"],
  DEV,
  "2026-11-25T15:40:00+01:00",
  "Add clientIp() for requests that come through nginx",
);
commit(
  "pr",
  ["src/login-throttle.js", "src/throttle-store.js", "src/app.js", "test/login-throttle.test.js"],
  DEV,
  "2026-11-27T10:21:00+01:00",
  "Throttle failed logins per client address",
);
commit("pr", ["test/login-app.test.js"], DEV, "2026-11-28T13:05:00+01:00", "Add HTTP tests for the 429 path");
commit(
  "pr",
  ["README.md", "CHANGELOG.md", "docs/runbooks/login-throttle.md"],
  DEV,
  "2026-12-01T16:48:00+01:00",
  "Document login throttling",
);

rmSync(join(ws, ".vally-setup"), { recursive: true, force: true });
