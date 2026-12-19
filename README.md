# Copilot kit

Portable Copilot skills, global personal defaults, and Vally evals calibrated for frontier models.

## Layout

- `skills/` holds portable personal skills. `unslop` and `staged-ops` auto-trigger; the remaining ten set `disable-model-invocation: true`.
- `instructions/personal-defaults.instructions.md` holds portable global defaults. Machine-specific rules stay outside git in `~/.copilot/instructions/machine-local.instructions.md`, using `instructions/machine-local.instructions.example.md` as a starting template.
- `scripts/knowledge_graph.py` and `config/knowledge-roots.example.json` back the `mine-session-knowledge` and `knowledge-graph` skills. Each profile (`personal`, `work`, or custom) keeps atomic Markdown notes and a compiled central Graphify graph under its own OneDrive folder, while AST caches and temporary session exports stay outside OneDrive in local app cache.
- `evals/` holds the pinned Vally suite, fixtures, Node program graders, unit tests, and A/B or multi-model experiments.
- [Windows voice companion](voice-companion/README.md) runs separately. Use `.\voice-companion\overlay.cmd` for push-to-talk or `.\voice-companion\start.cmd` to type offline. Add `--live` to `start.cmd` to review messages for existing VS Code chats.

## Install on a machine

On Windows, link skills, `personal-defaults.instructions.md`, `scripts/`, and `evals/` into `~/.copilot/` without touching machine-local config:

```powershell
.\install.ps1
```

On macOS or Linux:

```bash
./install.sh
```

Pass `-Copy` on Windows or `--copy` on macOS and Linux to copy files instead of linking them.

When you ask an agent to push without naming a target, `personal-defaults` reads `copilot-kit.pushTarget` from git config. `main` syncs with `origin/main` and pushes there, and `branch` pushes the current branch. Any other value, or none, makes the agent ask. Set `main` globally only on a machine where every repo is yours:

```shell
git config --global copilot-kit.pushTarget main
```

Inside a repo, the same command without `--global` overrides the machine default for that repo:

```shell
git config copilot-kit.pushTarget branch
```

## Knowledge graph POC

Install Graphify with Leiden clustering once, then copy `config/knowledge-roots.example.json` to `~/.copilot/knowledge-roots.json` and point each profile (`personal`, `work`) at its OneDrive root and local repos:

```powershell
uv tool install "graphifyy[leiden]"
uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py profiles
uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py compile --profile personal
```

## Run evals

Install the pinned Vally CLI once, then run lint or eval scripts from `evals/`:

```powershell
cd evals
npm install
npm run lint
npm run eval
npm run matrix
```

See `evals/README.md` for suite and experiment details.

## Attribution

`skills/bro`, `skills/blast-radius`, and `skills/unslop` originate from or adapt Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) plugin in `cursor/plugins`, licensed under MIT. See `THIRD_PARTY_NOTICES.md` for the full license text and adaptation notes.
