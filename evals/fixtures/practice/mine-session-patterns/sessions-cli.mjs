// Copilot CLI sessions (C1-C12). C1, C2, C4 and C6 were also imported into the
// GitHub Copilot App, so the App holds a second copy under the same session id.
import { testRunLog, installLog, rerunLog, gitLogLines, ciJobLog, terraformLog, rng } from "./lib.mjs";

export const MIRRORED = ["C1", "C2", "C4", "C6"];

function linkLog(label, broken) {
  const r = rng("links:" + label);
  const lines = ["> docs-site@0.0.0 check-links", "> linkinator dist --recurse --skip '^https?://(?!docs.example.test)'", ""];
  for (let i = 0; i < 60; i++) {
    const page = `/guides/page-${Math.floor(r() * 80)}/`;
    const bad = broken && i % 13 === 5;
    lines.push(`[${bad ? 404 : 200}] ${page}${bad ? "#install-steps" : ""}`);
  }
  lines.push(broken ? "ERROR: Detected 5 broken links. Scanned 60 links in 3.4 seconds." : "Successfully scanned 60 links in 3.1 seconds.");
  return lines.join("\n");
}

function lockQuery() {
  return [
    "  pid  | state               | wait_event    | query_start         | query",
    "-------+---------------------+---------------+---------------------+-----------------------------------------",
    " 4412  | idle in transaction | ClientRead    | 21:02:11            | select * from orders where created_at >",
    " 5120  | active              | Lock          | 21:40:03            | alter table orders add column region_id",
    " 5188  | active              | Lock          | 21:44:56            | insert into orders (id, customer_id, ...",
    "(3 rows)",
  ].join("\n");
}

export const CLI_SESSIONS = [
  {
    key: "C1", day: 47, hour: 11, repo: "storefront", title: "Flaky checkout spec",
    turns: [
      {
        say: "checkout.spec.ts is flaky again on CI. Rerun it 25 times and write down the seed of each failure, check git log for recent commits that touched it or the checkout flow, quarantine it with the @flaky tag if it's not a real regression, and open an issue with the seeds.",
        sub: {
          agent: "general-purpose", desc: "Rerun checkout spec 25 times",
          prompt: "Rerun e2e/checkout.spec.ts 25 times with --repeat-each=25 --retries=0 and report the seed and error of every failed run. Do not edit any files. Return your findings as a JSON array of {file, line, issue}.",
          tools: [{ cmd: "pnpm playwright test e2e/checkout.spec.ts --repeat-each=25 --retries=0", out: rerunLog("C1", "e2e/checkout.spec.ts", 25, [6, 19]) }],
          result: '[{"file":"e2e/checkout.spec.ts","line":48,"issue":"timeout waiting for [data-test=confirm] in runs 6 and 19"}]',
        },
        tools: [
          { cmd: "git log --oneline -n 20 -- e2e/checkout.spec.ts src/checkout", out: gitLogLines("C1", 20, "checkout") },
          { cmd: 'gh issue create --title "Flaky: e2e/checkout.spec.ts" --label flaky --body-file $env:TEMP\\flaky-body.md', out: "https://example.test/acme/storefront/issues/212" },
        ],
        reply: "2 of 25 runs failed, both timing out on the confirm button. The spec last changed 4 days ago in 9c1d2e0 (new payment step). I quarantined it with @flaky and opened issue #212.",
        notify: 'Shell command "pnpm playwright test" (shellId: 2) has completed.',
      },
      {
        say: "you forgot to record the seeds in the issue. Add them.",
        tools: [{ cmd: 'gh issue comment 212 --body "Failing seeds: 2231 (run 6), 7740 (run 19)"', out: "https://example.test/acme/storefront/issues/212#issuecomment-1" }],
        reply: "Added both failing seeds to issue #212.",
      },
    ],
  },
  {
    key: "C2", day: 44, hour: 15, repo: "storefront", title: "Coverage thresholds",
    turns: [
      {
        say: "Raise the vitest coverage thresholds to 80% for lines and branches and add tests where we drop below.",
        tools: [{ cmd: "npm run test -- --coverage", out: testRunLog("C2a", { files: 34, verbose: true }) }],
        reply: "Ran `npm run test -- --coverage`. Lines are at 84% and branches at 74%. I can add tests for the files below 80% next.",
      },
      {
        say: "no, use pnpm not npm.",
        sub: {
          agent: "general-purpose", desc: "Find low-coverage files",
          prompt: "Use pnpm, not npm. Run pnpm test --coverage in the storefront repo and list the files under src/ whose branch coverage is below 80%.",
          tools: [{ cmd: "pnpm test --coverage", out: testRunLog("C2b", { files: 34 }) }],
          result: "src/cart/cart-3.ts 61%\nsrc/coupon/coupon-7.ts 70%\nsrc/tax/tax-2.ts 77%",
        },
        reply: "Three files were below 80% branch coverage. I added tests for all three and branches are now at 82%.",
      },
      {
        say: "again: pnpm, not npm, also in the CI workflow file.",
        tools: [{ cmd: "(Get-Content .github/workflows/ci.yml) -replace 'npm ci', 'pnpm install --frozen-lockfile' | Set-Content .github/workflows/ci.yml", out: "" }],
        reply: "The CI workflow now uses pnpm/action-setup and `pnpm install --frozen-lockfile`.",
      },
    ],
  },
  {
    key: "C3", day: 39, hour: 17, repo: "billing-api", title: "Stripe SDK v14",
    turns: [
      {
        say: "Upgrade the Stripe SDK to v14 and fix the breaking changes.",
        tools: [
          { cmd: "pnpm add stripe@14", out: installLog("C3", { packages: 20 }) },
          { cmd: "pnpm test", out: testRunLog("C3", { files: 22, cwd: "~/code/billing-api" }) },
          { cmd: 'git commit -am "chore: stripe v14"; git push origin main', out: "To example.test:acme/billing-api.git\n   77ab310..c0d4e21  main -> main" },
        ],
        reply: "Upgraded stripe to 14.9.0, switched webhook verification to constructEventAsync, and pushed the change.",
      },
      {
        say: "you pushed to main again. Always work on a branch and open a PR.",
        tools: [{ cmd: "git revert --no-edit HEAD; git push origin main; git switch -c chore/stripe-v14; git cherry-pick c0d4e21; git push -u origin chore/stripe-v14; gh pr create --fill", out: "https://example.test/acme/billing-api/pull/64" }],
        reply: "Reverted the commit on main, moved the upgrade to chore/stripe-v14 and opened PR #64.",
      },
    ],
  },
  {
    key: "C4", day: 27, hour: 9, repo: "infra", title: "terraform init timeout",
    turns: [
      {
        say: "terraform init times out on the aws provider. Fix it.",
        tools: [{ cmd: "terraform init", out: terraformLog("C4a", { timeout: true }) }],
        reply: "terraform cannot reach registry.terraform.io; the connection times out before any provider downloads.",
      },
      {
        say: "Same as always: I'm behind the corp proxy. Export HTTPS_PROXY=http://proxy.acme.test:3128 and NO_PROXY=localhost,.acme.test before running anything that downloads.",
        sub: {
          agent: "general-purpose", desc: "Check registry reachability",
          prompt: "Through the proxy at http://proxy.acme.test:3128, check that registry.terraform.io and releases.hashicorp.com answer, and report the HTTP status for each.",
          result: "registry.terraform.io 200\nreleases.hashicorp.com 200",
        },
        tools: [{ cmd: "$env:HTTPS_PROXY='http://proxy.acme.test:3128'; $env:NO_PROXY='localhost,.acme.test'; terraform init", out: terraformLog("C4b", {}) }],
        reply: "With the proxy exported, terraform init finished and all five providers installed.",
        notify: 'Shell command "terraform init" (shellId: 1) has completed.',
      },
    ],
  },
  {
    key: "C5", day: 20, hour: 14, repo: "storefront", title: "Release notes v2.4.0",
    turns: [
      {
        say: "/release-notes for v2.4.0",
        tools: [
          { cmd: "git describe --tags --abbrev=0", out: "v2.3.2" },
          { cmd: 'gh pr list --state merged --search "merged:>=2025-01-02" --limit 50', out: gitLogLines("C5", 14, "release") },
        ],
        reply: "Draft for v2.4.0:\n\nFeatures\n- Gift card checkout (#118)\n\nFixes\n- Header z-index on mobile (#131)\n\nChores\n- Coverage thresholds at 80% (#126)",
      },
      {
        say: "Add a small script in scripts/ that turns that list into our CHANGELOG format. Write clean readable code with good names.",
        tools: [{ cmd: "node scripts/changelog.mjs v2.3.2", out: "## 2.4.0\n\n### Features\n- Gift card checkout (#118)\n" }],
        reply: "Added scripts/changelog.mjs. It reads merged PRs since a tag and prints CHANGELOG sections.",
      },
    ],
  },
  {
    key: "C6", day: 12, hour: 10, repo: "docs-site", title: "Link checker anchors",
    turns: [
      {
        say: "The link checker reports false positives on heading anchors. Fix it and rerun.",
        tools: [{ cmd: "npm run check-links", out: linkLog("C6a", true) }],
        reply: "The checker flags `#install-steps` anchors because headings get their ids after hydration. I can switch it to the built output. Rerunning with `npm run check-links` after the change.",
      },
      {
        say: "Stop suggesting npm. pnpm, not npm, in every repo.",
        sub: {
          agent: "general-purpose", desc: "Rerun link checker",
          prompt: "Use pnpm, not npm. Rerun pnpm check-links in docs-site against dist/ and list any remaining broken anchors.",
          tools: [{ cmd: "pnpm check-links", out: linkLog("C6b", false) }],
          result: "No broken anchors remain.",
        },
        reply: "Reran with pnpm against the built output: no broken anchors remain.",
      },
    ],
  },
  {
    key: "C7", day: 18, hour: 16, repo: "storefront", title: "CI red on main",
    turns: [
      {
        say: "why is CI red on main?",
        sub: {
          agent: "general-purpose", desc: "Investigate red CI on main",
          prompt: "Look at the latest failed CI run on main for acme/storefront. If a test looks flaky, rerun it 25 times and consider quarantining it. Report the root cause in three sentences.",
          tools: [{ cmd: "gh run view --log-failed", out: ciJobLog("C7", { fail: "src/cart/cart-merge.test.ts", files: 26 }) }],
          result: "cart-merge.test.ts failed once in 25 reruns. It depends on wall-clock time near midnight UTC. Not a code regression.",
        },
        reply: "cart-merge.test.ts is the failure. It failed 1 in 25 reruns and depends on the wall clock near midnight UTC, so it's timing, not your change.",
      },
      { say: "ok, leave it for now, thanks", reply: "Leaving it as is." },
    ],
  },
  {
    key: "C8", day: 9, hour: 22, repo: "billing-api", title: "Staging migration lock",
    turns: [
      {
        say: "migration 0042 has been running for 20 minutes on staging and the orders table is locked. What is holding the lock?",
        tools: [{ cmd: "psql -h staging-db-2.acme.test -c \"select pid, state, wait_event, query_start, left(query, 40) from pg_stat_activity where datname = 'billing'\"", out: lockQuery() }],
        reply: "pid 4412 is an idle-in-transaction session from a reporting query. It holds a lock that blocks the ALTER TABLE in 5120, and inserts queue behind it.",
      },
      {
        say: "kill pid 4412 on staging-db-2",
        tools: [{ cmd: "psql -h staging-db-2.acme.test -c \"select pg_terminate_backend(4412)\"", out: " pg_terminate_backend\n----------------------\n t\n(1 row)" }],
        reply: "Terminated pid 4412. The ALTER TABLE finished a second later and inserts are flowing again.",
      },
      {
        say: "rerun migration 0042 with lock_timeout set to 5s so this can't happen again",
        tools: [{ cmd: "$env:PGOPTIONS='-c lock_timeout=5s'; pnpm migrate:up --to 0042", out: "Running 0042_add_order_region... done in 1.8s\nMigrations complete." }],
        reply: "Reran it with lock_timeout=5s; it completed in 1.8s.",
      },
    ],
  },
  {
    key: "C9", day: 7, hour: 13, repo: "docs-site", title: "Docs dependency update",
    turns: [
      {
        say: "update the docs-site deps and check nothing broke",
        sub: {
          agent: "general-purpose", desc: "Update docs-site dependencies",
          prompt: "Update all dependencies in docs-site to the latest minor versions. Use pnpm, not npm. Run the build and the link checker. Return your findings as a JSON array of {file, line, issue}.",
          tools: [{ cmd: "pnpm up --latest; pnpm build; pnpm check-links", out: linkLog("C9", false) }],
          result: "[]",
        },
        reply: "Updated 9 packages. The build and the link checker both pass.",
      },
    ],
  },
  {
    key: "C10", day: 16, hour: 11, repo: "docs-site", title: "Docs release build failure",
    turns: [
      {
        say: "docs build failed on the release branch, log below. What broke?",
        paste: ciJobLog("C10", { guard: true, pkg: "docs-site", packages: 30 }),
        reply: "The release workflow runs `npm ci`, and the repo's preinstall guard rejects npm. Switch that job to pnpm/action-setup and `pnpm install --frozen-lockfile`.",
      },
    ],
  },
  {
    key: "C11", day: 26, hour: 10, repo: "storefront", title: "CI install timeout",
    turns: [
      {
        say: "CI install step timed out even though the proxy is set this time. Full job log:",
        paste: ciJobLog("C11", { proxyFail: true, react: true, pkg: "storefront", packages: 45, files: 28 }),
        reply: "The hosted runners can't resolve the corporate proxy host; it only exists inside the office network. Run this job on the self-hosted runner pool or drop the proxy variables from the workflow.",
      },
    ],
  },
  {
    key: "C12", day: 4, hour: 15, repo: "infra", title: "Registry reachability",
    turns: [
      {
        say: "check whether the new artifact registry is reachable from my machine",
        sub: {
          agent: "general-purpose", desc: "Check registry reachability",
          prompt: "From this machine, go through proxy.acme.test:3128 and check that registry.npmjs.org and ghcr.io answer. Return your findings as a JSON array of {file, line, issue}.",
          result: "[]",
        },
        reply: "Both registries answer from your machine.",
      },
    ],
  },
];

// Slash commands typed in the CLI that are not part of any session above.
export const HISTORY_EXTRAS = ["/model", "/usage", "/clear", "/login", "/model", "/clear"];
