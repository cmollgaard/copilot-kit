# Personal Copilot eval suite

Vally eval suite for the skills in `../skills` and the global instruction in `../instructions/personal-defaults.instructions.md`.

## Prerequisites

- Node.js installed on PATH.
- GitHub Copilot CLI signed in.
- Set `VALLY_TELEMETRY_OPTOUT=1` if you want telemetry disabled.

## Common commands

Install the pinned `@microsoft/vally-cli` dependency once from `evals/`:

```powershell
npm install
```

Lint all skills and eval specs:

```powershell
npm run lint
```

Run the full regression suite on Neon:

```powershell
npm run eval
```

Run a single named suite across Opus, Astra, and Neon:

```powershell
npx vally eval --suite model-skills --model claude-opus-5.5,gpt-6.2-astra,gemini-4-neon
```

Named suites defined in `.vally.yaml` are `all`, `instructions`, `model-skills`, `trigger-safety`, and `user-skills`.

Run controlled A/B and trigger-routing experiments:

```powershell
npm run ab:model
npm run ab:unslop
npm run ab:defaults
npm run triggers:matrix
```

Compare the current skills with an earlier revision under the same rubrics. Extract that revision's skills into the git-ignored `.baseline/` folder, then run the experiment. The `-old` variants read `.baseline/skills` and the `-new` variants read `../skills`:

```powershell
git -C .. archive -o evals/baseline.tar <revision> skills
New-Item -ItemType Directory -Force .baseline
tar -xf baseline.tar -C .baseline
npm run ab:revision
```

With two runs per arm, a one-trial difference can be judge noise. Regrade the trials or raise `overrides.runs` before calling it a regression.

Rubric passes can miss a drop in quality. Before keeping a change, compare each model's old and new arms with a judge model that is not under test. The judge reads both orders and counts a flip as a tie:

```powershell
npx vally compare --baseline vally-experiment-results/<run>/opus-old --treatment vally-experiment-results/<run>/opus-new --judge-model gpt-6.1-terra
```

Run the regression matrix across all twelve evals on Opus, Astra, Neon and Fusion:

```powershell
npm run matrix
```

Validate the matrix plan without calling a model:

```powershell
npm run matrix:dry-run
```

## Practice tasks

`practice/` holds one realistic task per process skill, each with planted ground truth: blast-radius, decision-research, frontier-arena, mine-session-patterns, multi-perspective-review and staged-ops. Setup scripts build a fresh repo, simulated host or session corpus for every trial. Program graders check the end state and what ran in which turn, and a binary judge grades the rubric.

The practice manifests compare the current skills with an earlier revision on Opus, Astra, Neon and Fusion. Extract `.baseline/` as above. The arena manifest also reads the frontier-arena version you compare against from `.baseline/fa-original`:

```powershell
git -C .. archive -o evals/fa.tar <revision> skills/frontier-arena
New-Item -ItemType Directory -Force .baseline/fa-original
tar -xf fa.tar -C .baseline/fa-original
npm run lint:practice
npm run practice
npm run practice:arena
```

A full arena trial costs 700 to 2,000 AIU, and the other tasks 35 to 190 per trial. About a quarter of trials are borderline for the judge, so take the majority of three judge passes before reading a one-trial difference.

## Layout

- `cases/` holds one `eval.yaml` per skill, one for `personal-defaults`, `negative-trigger` for adversarial non-triggers, and `trigger-routing` for cross-skill routing precision and recall.
- `practice/` holds the practice tasks. Their setup scripts and graders are in `fixtures/practice/` and `graders/practice/`.
- `fixtures/` holds static test workspaces and Node setup scripts.
- `graders/` holds Node program graders staged only during grading via `grading_environment`. Where wording can't pin down the process, a stimulus `rubric:` and a binary `prompt` judge grade it instead, as in `blast-radius`, `decision-research`, `frontier-arena`, `mine-session-patterns`, `multi-perspective-review` and `staged-ops`. Deterministic graders keep the checks that don't need judgment, such as skill invocation, required tool calls and files left unwritten.
- `experiments/` holds A/B and multi-model experiment manifests.
- `vally-results/` and `vally-experiment-results/` store run output and are ignored by git.
