# 🚀 Acme Sync Quickstart Guide — Seamless Local Setup

In 2022 the infrastructure team spent four sprints debating pull-based versus push-based workers before adopting a single CLI runner.

We are excited to showcase our pivotal syncing substrate! It doesn't just copy files, it fundamentally transforms your local developer workflow; in order to leverage it, simply follow these easy steps.

- **Prerequisites:** Prerequisites include Node 20 or newer and/or a local `sync.toml` file.
- **Running a Preview:** Simply run `DRY_RUN=1 npx acme-sync --config sync.toml` (which previews file changes without modifying any files on disk).
- **Starting the Sync:** Easily run `npx acme-sync --config sync.toml` — it serves a local status endpoint on port 8787 (which you can curl to verify health).

Feel free to reach out if you have any questions!
