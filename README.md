# Copilot kit

Portable Copilot skills, global personal defaults, and Vally evals calibrated for frontier models.

## Layout

- `skills/` holds portable personal skills. `unslop` and `staged-ops` auto-trigger; the remaining seven set `disable-model-invocation: true`.
- `instructions/personal-defaults.instructions.md` holds portable global defaults. Machine-specific rules stay outside git in `~/.copilot/instructions/machine-local.instructions.md`, using `instructions/machine-local.instructions.example.md` as a starting template.
- `evals/` holds the pinned Vally suite, fixtures, Node program graders, and A/B or multi-model experiments.

## Install on a machine

On Windows, link skills, `personal-defaults.instructions.md`, and `evals/` into `~/.copilot/` without touching machine-local instructions:

```powershell
.\install.ps1
```

On macOS or Linux:

```bash
./install.sh
```

Pass `-Copy` on Windows or `--copy` on macOS and Linux to copy files instead of linking them.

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
