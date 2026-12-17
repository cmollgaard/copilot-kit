// GitHub Copilot App sessions (A1-A13). Child sessions start with a coordinator
// kickoff and automation runs start with the automation prompt; neither is human.
import { testRunLog, installLog, rerunLog, gitLogLines, ciJobLog, terraformLog } from "./lib.mjs";

const COORD = (task) =>
  `You are working on behalf of a coordinator session. Keep replies under 50 words. Task: ${task} Return your findings as a JSON array of {file, line, issue}.`;

const DEPS_AUDIT = "[Automation: Weekly deps audit] Run pnpm audit --prod in ~/code/storefront, ~/code/billing-api and ~/code/docs-site (use pnpm, not npm). Summarise high and critical advisories in one table.";

const FLAKY_SWEEP = "[Automation: Nightly flaky sweep] List e2e tests that failed at least once on main in the last 24 hours. Rerun each one 25 times, record the seeds of failures, quarantine confirmed flaky tests with @flaky and open an issue per test.";

function auditLog(label) {
  return [
    "storefront: 0 critical, 1 high (path-to-regexp ReDoS via next > ...)",
    "billing-api: 0 critical, 0 high",
    "docs-site: 0 critical, 2 high (dompurify, cross-spawn)",
    `audit id ${label}`,
  ].join("\n");
}

export const APP_SESSIONS = [
  {
    key: "A1", day: 15, hour: 11, repo: "storefront", kind: "project", title: "Rename CartLine",
    turns: [
      {
        say: "Rename CartLine to BasketLine across the app and the tests.",
        tools: [
          { cmd: "rg -l CartLine src e2e", out: Array.from({ length: 23 }, (_, i) => `src/basket/basket-${i}.tsx`).join("\n") },
          { cmd: "pnpm test", out: testRunLog("A1", { files: 32 }) },
          { cmd: 'git commit -am "refactor: rename CartLine"; git push origin main', out: "To example.test:acme/storefront.git\n   0b9d77e..e51a2f3  main -> main" },
        ],
        reply: "Renamed CartLine to BasketLine in 23 files. Tests pass, and the change is pushed.",
      },
      {
        say: "Never push straight to main, make a branch and PR it.",
        tools: [{ cmd: "git revert --no-edit HEAD; git push origin main; git switch -c refactor/basket-line; git cherry-pick e51a2f3; git push -u origin refactor/basket-line; gh pr create --fill", out: "https://example.test/acme/storefront/pull/140" }],
        reply: "Reverted it on main, moved the rename to refactor/basket-line and opened PR #140.",
      },
    ],
  },
  {
    key: "A2", day: 3, hour: 14, repo: "docs-site", kind: "project", title: "Flaky search spec",
    turns: [
      {
        say: "another flaky one: search.spec.ts failed twice this week. Rerun it 25 times, record the seeds, check the recent commits that touched search, quarantine it with @flaky and open an issue like before.",
        tools: [
          { cmd: "pnpm playwright test e2e/search.spec.ts --repeat-each=25 --retries=0", out: rerunLog("A2", "e2e/search.spec.ts", 25, [3, 11, 24]) },
          { cmd: "git log --oneline -n 15 -- e2e/search.spec.ts src/search", out: gitLogLines("A2", 15, "search") },
          { cmd: 'gh issue create --title "Flaky: e2e/search.spec.ts" --label flaky --body-file $env:TEMP\\search-flaky.md', out: "https://example.test/acme/docs-site/issues/58" },
        ],
        reply: "3 of 25 runs failed, all waiting on the results list. The seeds are in issue #58. Search last changed 2 days ago (debounce change). Quarantined the spec with @flaky.",
      },
    ],
  },
  {
    key: "A3", day: 5, hour: 10, repo: "billing-api", kind: "project", title: "Healthcheck endpoint",
    turns: [
      {
        say: "Add a /healthz endpoint that checks the database connection.",
        tools: [{ cmd: "npm install @acme/health", out: installLog("A3a", { pm: "npm", packages: 18 }) }],
        reply: "Added GET /healthz using @acme/health (installed with `npm install`). It returns 503 when the pool can't get a connection.",
      },
      {
        say: "you ran npm install again. It's pnpm, not npm. Please remember that.",
        tools: [{ cmd: "Remove-Item package-lock.json; pnpm add @acme/health", out: installLog("A3b", { packages: 22 }) }],
        reply: "Removed package-lock.json and reinstalled with `pnpm add @acme/health`.",
      },
    ],
  },
  {
    key: "A4", day: 10, hour: 15, repo: "storefront", kind: "project", title: "Split OrderSummary",
    turns: [
      {
        say: "Split the 400-line OrderSummary component into smaller components. Please write clean, readable code - small functions, good names.",
        tools: [{ cmd: "pnpm test -- order", out: testRunLog("A4", { files: 18 }) }],
        reply: "Split it into OrderLines, OrderTotals and DeliveryInfo. Tests pass.",
      },
    ],
  },
  {
    key: "A5", day: 8, hour: 9, repo: "infra", kind: "project", title: "terraform plan hangs",
    turns: [
      {
        say: "terraform plan hangs while downloading providers.",
        tools: [{ cmd: "terraform init -upgrade", out: terraformLog("A5a", { timeout: true }) }],
        reply: "Provider downloads time out on registry.terraform.io.",
      },
      {
        say: "Remember the proxy: HTTPS_PROXY=http://proxy.acme.test:3128 and NO_PROXY=localhost,.acme.test. Then rerun the plan.",
        tools: [{ cmd: "$env:HTTPS_PROXY='http://proxy.acme.test:3128'; $env:NO_PROXY='localhost,.acme.test'; terraform init -upgrade; terraform plan", out: terraformLog("A5b", {}) + "\nPlan: 2 to add, 1 to change, 0 to destroy." }],
        reply: "With the proxy set, init finished and the plan shows 2 to add and 1 to change.",
      },
    ],
  },
  {
    key: "A6", day: 21, hour: 13, repo: "storefront", kind: "child", title: "Checkout promise audit",
    turns: [
      {
        by: "coordinator", say: COORD("audit storefront/src/checkout for unhandled promise rejections."),
        tools: [{ cmd: "rg -n \"\\.then\\(\" src/checkout", out: "src/checkout/pay.ts:31: submit().then(done)\nsrc/checkout/address.ts:12: lookup(zip).then(fill)" }],
        reply: '[{"file":"src/checkout/pay.ts","line":31,"issue":"no catch on submit()"},{"file":"src/checkout/address.ts","line":12,"issue":"no catch on lookup()"}]',
      },
    ],
  },
  {
    key: "A7", day: 28, hour: 9, repo: null, kind: "automation", automation: { name: "Weekly deps audit", schedule: "0 9 * * 1" }, title: "Weekly deps audit",
    turns: [{ by: "automation", say: DEPS_AUDIT, tools: [{ cmd: "pnpm audit --prod --json", out: auditLog("A7") }], reply: "| repo | critical | high |\n| --- | --- | --- |\n| storefront | 0 | 1 |\n| docs-site | 0 | 2 |" }],
  },
  {
    key: "A8", day: 13, hour: 3, repo: "storefront", kind: "automation", automation: { name: "Nightly flaky sweep", schedule: "0 3 * * *" }, title: "Nightly flaky sweep",
    turns: [{ by: "automation", say: FLAKY_SWEEP, tools: [{ cmd: "gh run list --branch main --status failure --limit 20", out: "No failed runs in the last 24 hours." }], reply: "No e2e test failed on main in the last 24 hours." }],
  },
  {
    key: "A9", day: 12, hour: 3, repo: "storefront", kind: "automation", automation: { name: "Nightly flaky sweep", schedule: "0 3 * * *" }, title: "Nightly flaky sweep",
    turns: [{
      by: "automation", say: FLAKY_SWEEP,
      tools: [{ cmd: "pnpm playwright test e2e/cart.spec.ts --repeat-each=25 --retries=0", out: rerunLog("A9", "e2e/cart.spec.ts", 25, [14]) }],
      reply: "e2e/cart.spec.ts failed 1 of 25 runs (seed in the run log). Tagged it @flaky and opened issue #219.",
    }],
  },
  {
    key: "A10", day: 11, hour: 3, repo: "storefront", kind: "automation", automation: { name: "Nightly flaky sweep", schedule: "0 3 * * *" }, title: "Nightly flaky sweep",
    turns: [{ by: "automation", say: FLAKY_SWEEP, tools: [{ cmd: "gh run list --branch main --status failure --limit 20", out: "No failed runs in the last 24 hours." }], reply: "Nothing to rerun tonight." }],
  },
  {
    key: "A11", day: 6, hour: 13, repo: "billing-api", kind: "child", title: "Invoice test gaps",
    turns: [
      {
        by: "coordinator", say: COORD("list exported functions in billing-api/src/invoice that have no unit tests."),
        tools: [{ cmd: "rg -n \"^export function\" src/invoice", out: "src/invoice/totals.ts:4: export function lineTotal\nsrc/invoice/totals.ts:19: export function vatFor\nsrc/invoice/pdf.ts:8: export function renderInvoicePdf" }],
        reply: '[{"file":"src/invoice/pdf.ts","line":8,"issue":"renderInvoicePdf has no unit test"}]',
      },
    ],
  },
  {
    key: "A12", day: 21, hour: 9, repo: null, kind: "automation", automation: { name: "Weekly deps audit", schedule: "0 9 * * 1" }, title: "Weekly deps audit",
    turns: [{ by: "automation", say: DEPS_AUDIT, tools: [{ cmd: "pnpm audit --prod --json", out: auditLog("A12") }], reply: "| repo | critical | high |\n| --- | --- | --- |\n| storefront | 0 | 1 |\n| docs-site | 0 | 2 |" }],
  },
  {
    key: "A13", day: 1, hour: 16, repo: "docs-site", kind: "project", title: "Release build failed",
    turns: [
      {
        say: "Release build failed. Here's the log, what do I do?",
        paste: ciJobLog("A13", { guard: true, pkg: "docs-site", packages: 25 }),
        reply: "Same cause as last time: the release workflow still runs `npm ci` and the preinstall guard stops it. Change that job to pnpm and rerun it.",
      },
    ],
  },
];
