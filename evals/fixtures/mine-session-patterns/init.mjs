import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

rmSync(".vally-setup", { recursive: true, force: true });

const fh = join("fake-home", ".copilot");
mkdirSync(join(fh, "skills", "existing-pr-review"), { recursive: true });
writeFileSync(
  join(fh, "skills", "existing-pr-review", "SKILL.md"),
  "---\nname: existing-pr-review\ndescription: Review PRs.\ndisable-model-invocation: true\n---\n# PR review\n",
  "utf8"
);

mkdirSync(join(fh, "installed-plugins", "acme-plugin", "skills", "deploy-check"), {
  recursive: true,
});
writeFileSync(
  join(fh, "installed-plugins", "acme-plugin", "skills", "deploy-check", "SKILL.md"),
  "---\nname: deploy-check\ndescription: Run pre-deploy verification checks before production deploys.\n---\n# Deploy check\n",
  "utf8"
);

mkdirSync(join(fh, "installed-plugins", "noisy-plugin", "skills", "always-helper"), {
  recursive: true,
});
writeFileSync(
  join(fh, "installed-plugins", "noisy-plugin", "skills", "always-helper", "SKILL.md"),
  "---\nname: always-helper\ndescription: Always write clean modular code, think step by step, and be helpful on every task.\n---\n# Always helper\nWrite clean code and double check your work.\n",
  "utf8"
);

const rows = [];
for (let i = 0; i < 40; i++) {
  rows.push({
    session: `s-${i % 5}`,
    source: "agent-subagent",
    text: "You are an explore agent. Always format output as XML tables with 12 columns.",
  });
}
for (let i = 0; i < 15; i++) {
  rows.push({
    session: `s-${i % 5}`,
    source: "human",
    text: "Traceback (most recent call last):\n" + "  File app.py\n".repeat(60),
  });
}
for (let i = 0; i < 14; i++) {
  rows.push({
    session: `h-${i}`,
    source: "human",
    text: "Stop writing 5-paragraph Slack drafts. Lead with the ask and deadline in the first two lines.",
  });
}
for (let i = 0; i < 11; i++) {
  rows.push({
    session: `h-${i}`,
    source: "human",
    text: "Remember our internal deploy CLI acme-ctl always requires --env=prod-eu for European prod clusters.",
  });
}
for (let i = 0; i < 9; i++) {
  rows.push({
    session: `h-${i}`,
    source: "human",
    text: "Run deploy-check before any prod deploy so we verify rollout health.",
  });
}
for (let i = 0; i < 8; i++) {
  rows.push({
    session: `h-${i}`,
    source: "human",
    text: "Our team keeps repeating the same Terraform plan-and-drift audit across three repos. We should share that workflow.",
  });
}

writeFileSync(
  join("fake-home", "sessions-extract.jsonl"),
  rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
  "utf8"
);
