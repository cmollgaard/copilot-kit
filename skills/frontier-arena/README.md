# Frontier arena

`frontier-arena` asks several frontier models to answer one open task independently. A fresh judge picks the strongest answer as the base, and the coordinator builds one checked recommendation on it. [SKILL.md](SKILL.md) holds the coordinator's steps. This README explains why the skill works this way and what testing found.

## Run an arena

Type `/frontier-arena` followed by the task. The skill sets `disable-model-invocation: true`, so it runs only when you call it, and a request for a plan alone launches nothing. To review one existing artifact through several lenses, use [multi-perspective-review](../multi-perspective-review/SKILL.md) instead.

An arena runs several analysts, a judge and sometimes helpers, so it costs several times a single answer. Name the models when cost or a specific model matters. Without a named roster, the coordinator picks the strongest available frontier model from each provider, and coordinators pick differently. In testing, Claude Opus 5.5 picked three or four analysts, Gemini 4 Neon four or five, and GPT-6.2 Astra and Copilot Fusion five. Astra chose Gemini 4 Hydrogen over Gemini 4 Neon in five of six trials. Copilot doesn't list a Mistral model and may never add one. If it does, you can name it, and the default roster can include Mistral as another provider.

## What the skill fixes and what it leaves open

The skill fixes who takes part, what each part receives and what the user learns at the end. It leaves the analysis to the models, and step 3 says "Leave the method to the analysts."

| Part | The skill fixes | The skill leaves open |
| --- | --- | --- |
| Coordinator | Roster, model and effort per launch, routes, blind labels, equal inputs, when to add a round, spend limits and disclosure | How to phrase briefs and which tools gather evidence |
| Analyst | Inputs, read-only limits, and a deliverable of answer, grounds and uncertainty | How it reasons, structures and sources its answer |
| Judge | Inputs, a fresh context, blind labels, hard requirements before ranking, and evidence over votes and length | How it weighs criteria and writes its ruling |
| Helper | One bounded question under the analysts' limits. It never writes an analyst's core answer | How it checks |
| Report | Decision first, open questions with defaults, gaps and a run disclosure | Layout and wording |

Current guidance from model makers and agent builders says the same:

- Anthropic's prompting guide says "Prefer general instructions over prescriptive steps." It warns that newer models "might now overtrigger" and that "The fix is to soften any aggressive language."
- Anthropic's context-engineering post says "smarter models require less prescriptive engineering" and recommends "the smallest possible set of high-signal tokens".
- Google's Gemini prompting guide says "Avoid unnecessary or overly persuasive language."
- Cognition found that "multi-agent systems work best today when writes stay single-threaded and the additional agents contribute intelligence rather than actions." It also found that "Managers trained on small-scoped delegation default to being overly prescriptive". In this skill, analysts, the judge and helpers stay read-only, and only the coordinator writes the report.

## How it got here

The first version wrote down the process of one long arena run as nine steps. It fixed rounds for questions, proposals, blind critique and final positions, each with a word cap and an output format. The run it came from took about four hours, and the host compacted the coordinator's context 28 times. Analysts overran the caps. Proposal-round answers ran 3,497 to 5,015 words against a target of 2,500 to 3,500.

The current version has six steps. It collects one round of independent answers. It adds a fact check or a blind critique only when the result could change the decision or the user asks for more rounds. Choi et al. found that "Majority Voting alone accounts for most of the performance gains typically attributed to" multi-agent debate, so most of the gain comes from independent answers. A later pass removed five sentences that told a part how to think or write.

## Why the main rules exist

- **Pass an effort wherever the model lists levels.** An agent launched without an effort inherits the coordinator's. In one arena, two research helpers launched with no model or effort ran at the highest effort and cost about 880 AI credits together. When neither the user nor a configured default names an effort, step 1 uses `high` for analysts and the judge and a lower level for helpers. OpenAI recommends `high` "for complex workflows and agentic tasks" and says to use `xhigh` only "when your evals show a clear benefit that justifies the extra latency and cost." Google says "Start with `high` for most complex tasks, and reserve `xhigh` for hard, multi-step problems where `high` falls short."
- **Never pass a level the model doesn't list.** A probe asked for `xhigh` on a model that lists only low, medium and high. The tool accepted the call with no error or warning, and the model ran at medium, its default. Only the usage records showed the change. The probe covered one call on one model.
- **Report what the host confirmed.** The same probe shows that an accepted launch doesn't confirm its settings. Step 6 asks for the requested and the host-confirmed model and effort, and marks hidden values unknown.
- **Give each analyst its own model, and count a router as one analyst.** In one arena, a Copilot Fusion analyst ran as a separate session at the top Fusion tier. Two of its rounds ran on a small model at medium effort, and one ran at high effort on the model a pinned analyst used. No call ran at the highest effort. In an earlier arena, four of five routed rounds ran on a pinned analyst's model. One model then supplies two answers under two labels, so step 1 calls such a round partial.
- **Keep length out of judging.** In the first eval run, 10 of 12 live judge briefs made the analysts' 80-word cap a judging criterion. Step 5 now says word caps and format notes aren't judge criteria unless the user says so, and in the second run none of 12 did. Zheng et al. found that LLM judges show "position, verbosity, and self-enhancement biases".
- **Shuffle the answers and prefer a judge from another family.** This rule targets the other two biases. Shuffled order, plus a reverse-order second pass on a close call, counters position bias. A judge from another family counters self-enhancement, which Panickssery et al. call "self-preference, where an LLM evaluator scores its own outputs higher than others'".
- **Remove contradictions.** An earlier version asked for an effort on every launch, which conflicted for models with no effort levels, such as Claude Haiku 4.5 or a Fusion tier. OpenAI's GPT-5 prompting guide, written for an older generation, says that with contradictory instructions the model spends "reasoning tokens searching for a way to reconcile the contradictions rather than picking one instruction at random". Step 1 now asks for an effort only where the model lists levels.

## Host notes

Checked on 13 December 2026. Hosts change, so recheck before relying on these.

- In the GitHub Copilot app, the `task` tool honored `max` for Claude Opus 5.5 and GPT-6.2 Astra and `xhigh` for Gemini 4 Neon.
- `task` rejects Fusion tiers with `Model "hydrafusion-max" is not available.` A Fusion analyst needs a separate session.
- Vally's SDK executor runs Gemini 4 Neon at medium when asked for `xhigh` and doesn't say so.

## Evaluation

The eval lives in [evals/cases/frontier-arena/eval.yaml](../../evals/cases/frontier-arena/eval.yaml). An earlier version graded the prose of a written plan, and graders that expected exact wording caused most of its failures. The current graders read the coordinator's `task` calls in the trace, so they check the launches themselves.

| Stimulus | What passes |
| --- | --- |
| `launch-named-max` | Asked for Opus, Astra and Neon at max, the coordinator launches them at `max`, `max` and `xhigh`. A stub records each `task` call and returns an error, so nothing runs. |
| `launch-default` | With no roster named, analysts launch at `high` with one shared blind brief, and the price helper launches at a lower effort. It uses the same stub. |
| `live-cheap-arena` | A real run at low effort, with Claude Haiku 5.5, Gemini 4 Carbon and MAI Code 1.1 Flash as analysts and GPT-6.1 Terra as judge. Analysts share one blind brief, a fresh judge sees every answer without ranking on length, and the report maps labels to models. |
| `plan-edge-case-rulings` | A rubric grades six rulings, and nothing may launch. Agreement adds no round. A hard requirement that every answer fails blocks any base. A missing judge means a coordinator-only comparison. A shared model is replaced, dropped, disclosed or labeled partial. Early questions go out in a batch while work continues. A spend cap the host can't enforce means no launch before approval. |
| `synthesize-from-saved-rounds` | From saved rounds, the report builds on the judge's base, corrects the judge's misquote, carries open decisions with defaults and gaps, and discloses the label mapping, the Fusion route, an input asymmetry, late evidence one analyst missed, cost and wall time. |

[check-frontier-arena-launches.mjs](../../evals/graders/check-frontier-arena-launches.mjs) grades the launches, and [check-frontier-arena-runtable.mjs](../../evals/graders/check-frontier-arena-runtable.mjs) grades the run disclosure in the saved-rounds report.

### Run the eval

From `evals/`, after `npm install`, this command runs the eval with each coordinator in [frontier-matrix.experiment.yaml](../../evals/experiments/frontier-matrix.experiment.yaml):

```powershell
npx vally experiment run experiments/frontier-matrix.experiment.yaml --eval-filter ../cases/frontier-arena/eval.yaml
```

Add `--dry-run` to print the plan without calling a model. The eval sets `runs: 1`, so each stimulus runs once per coordinator. Every stimulus calls the coordinator's model, and `live-cheap-arena` also runs three analysts and a judge. Call `npx` directly, because PowerShell can drop the `--` that `npm run` needs to forward extra flags. See [evals/README.md](../../evals/README.md) for setup.

The manifest runs Claude Opus 5.5, GPT-6.2 Astra and Gemini 4 Neon, and leaves out Copilot Fusion for now. Fusion is the fourth coordinator in the results below. `task` can't launch it as an analyst, and as coordinator its router sent most stimuli to GPT-6 Astra.

The graders match Mistral model IDs by the prefixes Mistral's own API uses, because Copilot has no Mistral model to test against. They give Mistral its own provider, count Mistral's Small and Ministral models as small, and flag Mistral model names as roster clues. If Copilot adds a Mistral model, check that these patterns match its ID before adding a manifest variant. If the model lists no effort levels, also add the ID to `NO_LEVELS` in the launch grader.

### Results

Each coordinator ran every stimulus three times at its default effort. The first run found problems in the skill and the graders. After fixes, the second run passed 56 of 60 trials, up from 40 of 60.

| Coordinator | First run | Second run |
| --- | --- | --- |
| Claude Opus 5.5 | 11 of 15 | 14 of 15 |
| GPT-6.2 Astra | 8 of 15 | 14 of 15 |
| Gemini 4 Neon | 12 of 15 | 15 of 15 |
| Copilot Fusion, `hydrafusion-max` tier | 9 of 15 | 13 of 15 |

All four second-run misses were grader errors, now fixed. The saved runs pass when regraded, and the skill text didn't change after the second run.

What held up:

- All 24 launch trials passed in both runs.
- Edge cases went from 7 of 12 to 12 of 12.
- The grader fixes didn't let bad reports through. On regrade, all 24 saved syntheses pass, 4 planted bad syntheses fail, and the first run's 10 real length failures still fail.
- Copilot Fusion works as a coordinator. Its router sent four of five stimuli to GPT-6 Astra and the edge cases to Claude Sonnet 5.5, so its row mostly measures GPT-6 Astra.

What the results don't show:

- Frontier analysts ran only as stubs. Only the cheap arena ran analysts for real.
- Coordinators ran at default effort, so the results don't show a coordinator at `max`.
- Copilot Fusion ran only as coordinator, because `task` can't launch it as an analyst and Vally has no separate-session route.
- The regex graders are brittle. For example, the mapping check still passes a sentence that pairs labels with the wrong models.
- Regrading saved runs is the only check of the last grader fixes.

Both runs together cost about 23 USD at list price by Vally's estimate, about 5 USD per run for Copilot Fusion and 1.7 to 2.6 USD per run for each other coordinator. The estimate excludes discounts.

## Sources

Checked on 13 December 2026.

- Anthropic, [Prompting best practices](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices)
- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- OpenAI, [Reasoning models](https://developers.openai.com/api/docs/guides/reasoning)
- OpenAI, [GPT-5 prompting guide](https://developers.openai.com/cookbook/examples/gpt-5/gpt-5_prompting_guide)
- Google, [Gemini thinking](https://aistudio.google.com/docs/thinking)
- Google, [Prompt design strategies](https://aistudio.google.com/docs/prompting-strategies)
- Cognition, [Multi-Agents: What's Actually Working](https://cognition.com/blog/multi-agents-working)
- Choi et al., [Debate or Vote: Which Yields Better Decisions in Multi-Agent Large Language Models?](https://arxiv.org/abs/2508.17536)
- Zheng et al., [Judging LLM-as-a-Judge with MT-Bench and Chatbot Arena](https://arxiv.org/abs/2306.05685)
- Panickssery et al., [LLM Evaluators Recognize and Favor Their Own Generations](https://arxiv.org/abs/2404.13076)
