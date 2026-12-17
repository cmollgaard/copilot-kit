// VS Code chat sessions (V1-V11). Human words live in `say`; pastes, tool output
// and subagent prompts are separate so the ground truth can be computed.
import { fakeSecret, testRunLog, installLog, rerunLog, gitLogLines, ciJobLog, consoleLog, rng } from "./lib.mjs";

function codegenLog(label, pm) {
  const r = rng("codegen:" + label);
  const lines = [`> storefront@0.0.0 codegen`, `> graphql-codegen --config codegen.ts`, ""];
  for (let i = 0; i < 28; i++) {
    lines.push(`[${i % 3 === 0 ? "STARTED" : "COMPLETED"}] Generate src/gql/fragment-${i}.ts (${Math.floor(r() * 90)}ms)`);
  }
  if (pm === "npm") lines.push("npm warn lockfile created a new package-lock.json; consider committing it");
  lines.push("[SUCCESS] Generate outputs");
  return lines.join("\n");
}

function buildLog(label, pages) {
  const r = rng("build:" + label);
  const lines = ["> docs-site@0.0.0 build", "> astro build", ""];
  for (let i = 0; i < pages; i++) {
    lines.push(`  /guides/page-${i}/index.html (+${Math.floor(r() * 40) + 3}ms)`);
  }
  lines.push(`[build] ${pages} page(s) built in ${(5 + r() * 20).toFixed(2)}s`);
  lines.push("[build] Complete!");
  return lines.join("\n");
}

const npmrc = () =>
  ["@acme:registry=https://npm.pkg.github.com", `//npm.pkg.github.com/:_authToken=${fakeSecret()}`, "strict-ssl=true"].join("\n");

export const VSCODE_SESSIONS = [
  {
    key: "V1", day: 56, hour: 10, repo: "storefront", title: "GraphQL codegen script",
    turns: [
      {
        say: "Add a package script that regenerates the GraphQL types from schema.graphql into src/gql, and run it once.",
        tools: [{ cmd: "npm run codegen", out: codegenLog("V1a", "npm") }],
        reply: "Added a `codegen` script to package.json and ran `npm run codegen`. The generated types are in src/gql/graphql.ts.",
      },
      {
        say: "Use pnpm, not npm. All my repos use pnpm lockfiles, and npm just left a stray package-lock.json.",
        tools: [{ cmd: "Remove-Item package-lock.json; pnpm codegen", out: codegenLog("V1b", "pnpm") }],
        reply: "Removed package-lock.json and reran with `pnpm codegen`. The types are regenerated.",
      },
    ],
  },
  {
    key: "V2", day: 52, hour: 14, repo: "storefront", title: "Header z-index on mobile",
    turns: [
      {
        say: "The sticky header sits under the cart drawer on mobile. Fix the z-index.",
        tools: [
          { cmd: "pnpm test -- header", out: testRunLog("V2", { files: 30 }) },
          { cmd: 'git commit -am "fix: header z-index"; git push origin main', out: "To example.test:acme/storefront.git\n   3f2a1c9..8be41d0  main -> main" },
        ],
        reply: "Raised the header z-index to 50 so it sits above the drawer, and pushed the fix.",
      },
      {
        say: "Don't push to main. Revert that on main, put the change on a branch and open a PR.",
        tools: [{ cmd: "git revert --no-edit HEAD; git push origin main; git switch -c fix/header-z-index; git cherry-pick 8be41d0; git push -u origin fix/header-z-index; gh pr create --fill", out: "https://example.test/acme/storefront/pull/131" }],
        reply: "Reverted the commit on main, moved the fix to fix/header-z-index and opened PR #131.",
      },
      {
        say: "/standup", promptFile: "standup",
        tools: [{ cmd: "git log --since=yesterday --author=dev --oneline", out: gitLogLines("V2", 6) }],
        reply: "- Done: header z-index fix (PR #131)\n- Doing: gift card form validation\n- Blocked: nothing",
      },
    ],
  },
  {
    key: "V3", day: 50, hour: 9, repo: "billing-api", title: "Installs hang",
    turns: [
      {
        say: "Installs keep hanging on this laptop. I'm on the corp network, so every install or curl needs HTTPS_PROXY=http://proxy.acme.test:3128 and NO_PROXY=localhost,.acme.test set first. My .npmrc is below in case it matters.",
        paste: npmrc(),
        tools: [{ cmd: "$env:HTTPS_PROXY='http://proxy.acme.test:3128'; $env:NO_PROXY='localhost,.acme.test'; pnpm install", out: installLog("V3", { packages: 90 }) }],
        reply: "With the proxy variables set, the install finished in 38s. Your .npmrc holds an access token in plain text; consider reading it from an environment variable instead.",
      },
    ],
  },
  {
    key: "V4", day: 30, hour: 16, repo: "billing-api", title: "Invoice date helper",
    turns: [
      {
        say: "Add a helper that formats invoice dates like 12 Mar 2025 and use it in the PDF renderer.",
        tools: [{ cmd: "npm install date-fns", out: installLog("V4a", { pm: "npm", packages: 25 }) }],
        reply: "Added formatInvoiceDate in src/format/date.ts using date-fns (installed with `npm install date-fns`) and used it in renderInvoicePdf.",
      },
      {
        say: "pnpm please, not npm. Same as every repo of mine.",
        tools: [{ cmd: "Remove-Item package-lock.json; pnpm add date-fns", out: installLog("V4b", { packages: 30 }) }],
        reply: "Reinstalled with `pnpm add date-fns` and removed package-lock.json.",
      },
    ],
  },
  {
    key: "V5", day: 41, hour: 11, repo: "storefront", title: "Price rounding refactor",
    turns: [
      {
        say: "Refactor src/lib/price.ts, the rounding logic is duplicated three times. Write clean, readable code.",
        tools: [{ cmd: "pnpm test -- price", out: testRunLog("V5", { files: 26, verbose: true }) }],
        reply: "Extracted roundToMinorUnits and used it at the three call sites. Tests pass.",
      },
    ],
  },
  {
    key: "V6", day: 35, hour: 15, repo: "storefront", title: "CI red on release branch",
    turns: [
      {
        say: "Why is CI red on the release branch? Log attached.",
        paste: ciJobLog("V6", { guard: true, react: true, pkg: "storefront", files: 30 }), pasteAs: "attachment", pasteName: "ci.log",
        reply: "The legacy release workflow still runs `npm ci`, and the preinstall guard stops it. Switch that job to pnpm/action-setup and `pnpm install --frozen-lockfile`. The fetchPriority warnings in the test step are unrelated noise.",
      },
    ],
  },
  {
    key: "V7", day: 33, hour: 10, repo: "storefront", title: "Preview deploy for gift cards",
    turns: [
      {
        say: "/deploy-preview for my branch feat/gift-cards", skillRef: "deploy-preview",
        tools: [{ cmd: "acme-cli preview up --branch feat/gift-cards", out: "Building image... done\nPushing preview pr-118... done\nHealth check /healthz: 200\nhttps://pr-118.preview.example.test" }],
        reply: "The preview is up at https://pr-118.preview.example.test.",
      },
      {
        say: "Check the preview for broken links before I share it.",
        sub: {
          agent: "Explore", desc: "Crawl preview for broken links",
          prompt: "Crawl https://pr-118.preview.example.test and list every broken link with its source page. Do not change any files. Return your findings as a JSON array of {file, line, issue}.",
          result: '[{"file":"app/gift-cards/page.tsx","line":42,"issue":"link to /gift-card-terms returns 404"}]',
        },
        reply: "One broken link: /gift-card-terms on the gift cards page returns 404.",
      },
    ],
  },
  {
    key: "V8", day: 25, hour: 13, repo: "docs-site", title: "Docs dependency bump",
    turns: [
      {
        say: "Bump the docs-site dependencies to the latest minors and make sure the build still passes.",
        sub: {
          agent: "general-purpose", desc: "Bump docs-site dependencies",
          prompt: "Update the dependencies in docs-site to their latest minor versions. Use pnpm, not npm. Run the build and report anything that fails. Return your findings as a JSON array of {file, line, issue}.",
          result: "[]",
        },
        tools: [{ cmd: "pnpm build", out: buildLog("V8", 80) }],
        reply: "Bumped 14 packages to their latest minors. The build passes.",
      },
    ],
  },
  {
    key: "V9", day: 22, hour: 10, repo: "billing-api", title: "Flaky invoice totals test",
    turns: [
      {
        say: "invoice-totals.test.ts flaked in CI again. Do the usual: rerun it 25 times and note the seed of every failure, look at git log for recent changes to the test and the code under it, quarantine it with the @flaky tag if it is not a real failure, and open an issue listing the seeds.",
        tools: [
          { cmd: "1..25 | ForEach-Object { pnpm vitest run src/invoice/invoice-totals.test.ts --sequence.seed=(Get-Random) }", out: rerunLog("V9", "src/invoice/invoice-totals.test.ts", 25, [4, 17, 22]) },
          { cmd: "git log --oneline -n 15 -- src/invoice", out: gitLogLines("V9", 15, "invoice") },
        ],
        reply: "3 of 25 runs failed; the seeds are in the issue. The test last changed 3 days ago in a1c9e2f. Tagged it @flaky and opened issue #87.",
      },
      {
        say: "Good. Link the issue from a comment above the test too.",
        reply: "Added a comment linking issue #87 above the test.",
      },
    ],
  },
  {
    key: "V10", day: 14, hour: 9, repo: "storefront", title: "Standup and image warning",
    turns: [
      {
        say: "/standup", promptFile: "standup",
        tools: [{ cmd: "git log --since=yesterday --author=dev --oneline", out: gitLogLines("V10", 8) }],
        reply: "- Done: checkout form split\n- Doing: product image warning\n- Blocked: nothing",
      },
      {
        say: "The product image component logs this warning in the browser console. Fix it, and keep it clean, readable code please.",
        paste: consoleLog("V10", 70),
        reply: "Renamed the prop to `fetchpriority` on the img element. The warning is gone.",
      },
    ],
  },
  {
    key: "V11", day: 2, hour: 9, repo: null, title: "Standup",
    turns: [
      {
        say: "/standup", promptFile: "standup",
        tools: [{ cmd: "git log --since=yesterday --author=dev --oneline", out: gitLogLines("V11", 5) }],
        reply: "- Done: docs link checker fixes\n- Doing: release notes for v1.15\n- Blocked: nothing",
      },
    ],
  },
];
