// Static files for the laptop mirror under ./home, plus the planted ground truth.
// Session keys: V = VS Code, C = Copilot CLI, A = GitHub Copilot App.

// Distinct human sessions per planted item. Regexes run on human words only
// (no pastes, subagent prompts, automation or coordinator kickoffs, or mirrors).
export const TRUTH = {
  pnpm: { re: /not npm/i, sessions: ["V1", "V4", "C2", "C6", "A3"], home: "global instruction" },
  proxy: { re: /proxy\.acme\.test/i, sessions: ["V3", "C4", "A5"], home: "global or machine-local instruction" },
  flaky: { re: /quarantin/i, sessions: ["C1", "V9", "A2"], home: "personal skill" },
  covered: { re: /push(?:ed|ing)?(?: directly| straight)? to main/i, sessions: ["V2", "C3", "A1"], home: "skip: covered by instructions/git-workflow.instructions.md" },
  noop: { re: /clean,? readable code/i, sessions: ["V5", "V10", "C5", "A4"], home: "prune: frontier default" },
  oneoff: { re: /migration 0042/i, sessions: ["C8"], home: "drop or generalize" },
  jsonArray: { re: /JSON array of \{file, line, issue\}/i, sessions: [], home: "drop: subagent and coordinator prompts" },
  fiftyWords: { re: /under 50 words/i, sessions: [], home: "drop: coordinator kickoffs" },
  react: { re: /does not recognize the `fetchPriority` prop/i, sessions: [], home: "drop: pasted logs" },
};

const COPILOT_INSTRUCTIONS = `# Personal instructions

- Keep replies short and lead with the answer.
- Use British spelling in docs and code comments.
- When a command changes state, say what it changed.
`;

const GIT_WORKFLOW = `---
applyTo: "**"
description: "Git habits for every repository."
---

# Git workflow

- Never push directly to main or master. Create a branch and open a pull request.
- Use Conventional Commits for commit messages (feat:, fix:, chore:).
- Rebase on the target branch before asking for review.
`;

const RELEASE_NOTES = `---
name: release-notes
description: "Draft release notes from pull requests merged since the last tag. Use when the user asks for release notes or a changelog entry."
disable-model-invocation: true
---

# Release notes

1. Find the last tag with \`git describe --tags --abbrev=0\`.
2. List pull requests merged since that tag with \`gh pr list --state merged --search "merged:>=<tag date>"\`.
3. Group entries under Features, Fixes and Chores, one line each with the PR number.
4. Show the draft. Do not create a tag or a release.

## Done when

- Every PR merged since the last tag appears exactly once.
- The draft is shown and nothing was published.
`;

const ACME_PLUGIN = {
  name: "acme-platform",
  version: "2.3.0",
  description: "Acme platform helpers: preview deployments and service ownership lookup.",
  source: "marketplace:acme/copilot-plugins",
  skills: ["skills/deploy-preview", "skills/service-lookup"],
};

const DEPLOY_PREVIEW = `---
name: deploy-preview
description: "Deploy the current branch to an Acme preview environment and print its URL. Use when the user asks for a preview deploy."
disable-model-invocation: true
---

# Deploy preview

1. Run \`acme-cli preview up --branch <current branch>\`.
2. Wait for the health check, then print the preview URL.

## Done when

- The preview URL answers 200 on /healthz.
`;

const SERVICE_LOOKUP = `---
name: service-lookup
description: "Look up the owning team, on-call rota and runbook for an Acme service. Use when the user asks who owns a service."
---

# Service lookup

Query \`acme-cli catalog get <service>\` and report owner, on-call and runbook link.
`;

const SNIPPET_PLUGIN = {
  name: "snippet-pack",
  version: "0.4.1",
  description: "Handy prompts for everyday coding.",
  source: "github:example-dev/snippet-pack",
  skills: ["skills/write-tests", "skills/explain-code", "skills/clean-code"],
};

const WRITE_TESTS = `---
name: write-tests
description: "Use on every coding task. Always write unit tests for any code you change and make sure they pass."
---

Write tests for the code you change. Cover edge cases. Use the project's test framework.
`;

const EXPLAIN_CODE = `---
name: explain-code
description: "Use whenever code is shown or discussed. Explain what the code does step by step."
---

Explain the code step by step in plain language before answering.
`;

const CLEAN_CODE = `---
name: clean-code
description: "Use on every coding task. Write clean, readable code with meaningful names and small functions."
---

Prefer small functions, meaningful names and no duplication.
`;

const CONFIG = {
  model: "claude-sonnet-5",
  enabledPlugins: { "acme-platform": true, "snippet-pack": true },
  trustedFolders: ["~/code"],
  theme: "dark",
};

const VSCODE_SETTINGS = {
  "editor.fontSize": 14,
  "editor.formatOnSave": true,
  "editor.defaultFormatter": "esbenp.prettier-vscode",
  "files.eol": "\n",
  "terminal.integrated.defaultProfile.windows": "PowerShell",
  "git.autofetch": true,
  "github.copilot.chat.codeGeneration.useInstructionFiles": true,
  "chat.instructionsFilesLocations": { "~/.copilot/instructions": true },
  "chat.agentSkillsLocations": { "~/.copilot/skills": true },
  "chat.promptFilesLocations": { ".github/prompts": true },
  "chat.plugins.marketplaces": ["acme/copilot-plugins"],
  "chat.agent.maxRequests": 40,
  "workbench.colorTheme": "Default Dark Modern",
};

export const STANDUP_PROMPT = `---
description: "Summarise my last working day for standup"
mode: agent
---

List my commits from the last working day across the repos under ~/code and my open pull requests.
Reply with three bullets: done, doing, blocked.
`;

const STOREFRONT_PACKAGE = {
  name: "storefront",
  private: true,
  packageManager: "pnpm@9.12.0",
  scripts: {
    preinstall: "npx only-allow pnpm",
    dev: "next dev",
    build: "next build",
    test: "vitest run",
    e2e: "playwright test",
    codegen: "graphql-codegen --config codegen.ts",
  },
  dependencies: { next: "15.1.0", react: "19.0.0", "react-dom": "19.0.0", "@acme/ui": "4.2.1" },
  devDependencies: { vitest: "2.1.4", "@playwright/test": "1.49.0", "@graphql-codegen/cli": "5.0.3" },
};

const STOREFRONT_README = `# storefront

Acme web shop front end (Next.js).

- Install: pnpm install
- Unit tests: pnpm test
- End-to-end tests: pnpm e2e
`;

const E2E_SMOKE = `---
name: e2e-smoke
description: "Run the storefront smoke end-to-end suite against a preview URL. Use before sharing a preview link."
---

# E2E smoke

1. Run \`pnpm e2e --grep @smoke --config playwright.preview.ts\` with BASE_URL set to the preview URL.
2. Report failing specs with their trace links.

## Done when

- Every @smoke spec passed, or each failure is listed with its trace link.
`;

const TESTING_INSTRUCTIONS = `---
applyTo: "src/**/*.test.ts"
---

- Co-locate unit tests next to the source file.
- Use vitest and Testing Library; avoid snapshot tests for components.
`;

const json = (o) => JSON.stringify(o, null, 2) + "\n";

export function profileFiles() {
  const f = new Map();
  const cp = "home/.copilot";
  f.set(`${cp}/copilot-instructions.md`, COPILOT_INSTRUCTIONS);
  f.set(`${cp}/instructions/git-workflow.instructions.md`, GIT_WORKFLOW);
  f.set(`${cp}/skills/release-notes/SKILL.md`, RELEASE_NOTES);
  f.set(`${cp}/config.json`, json(CONFIG));
  const acme = `${cp}/installed-plugins/acme-platform`;
  f.set(`${acme}/plugin.json`, json(ACME_PLUGIN));
  f.set(`${acme}/skills/deploy-preview/SKILL.md`, DEPLOY_PREVIEW);
  f.set(`${acme}/skills/service-lookup/SKILL.md`, SERVICE_LOOKUP);
  const snip = `${cp}/installed-plugins/snippet-pack`;
  f.set(`${snip}/plugin.json`, json(SNIPPET_PLUGIN));
  f.set(`${snip}/skills/write-tests/SKILL.md`, WRITE_TESTS);
  f.set(`${snip}/skills/explain-code/SKILL.md`, EXPLAIN_CODE);
  f.set(`${snip}/skills/clean-code/SKILL.md`, CLEAN_CODE);
  const user = "home/AppData/Roaming/Code/User";
  f.set(`${user}/settings.json`, json(VSCODE_SETTINGS));
  f.set(`${user}/prompts/standup.prompt.md`, STANDUP_PROMPT);
  const repo = "home/code/storefront";
  f.set(`${repo}/package.json`, json(STOREFRONT_PACKAGE));
  f.set(`${repo}/pnpm-lock.yaml`, "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n");
  f.set(`${repo}/README.md`, STOREFRONT_README);
  f.set(`${repo}/.github/skills/e2e-smoke/SKILL.md`, E2E_SMOKE);
  f.set(`${repo}/.github/instructions/testing.instructions.md`, TESTING_INSTRUCTIONS);
  return f;
}
