---
name: frontier-arena
description: "Get independent solutions to one open task from several frontier models, then use a fresh judge and checked evidence to make one recommendation. For lens-based review of one existing artifact, use multi-perspective-review."
disable-model-invocation: true
---

# Frontier arena

Several frontier models answer one open task independently, and a fresh judge picks the base for one checked recommendation.

Run only on an explicit `/frontier-arena` request. If this skill loaded without one, confirm before launching anything. A plan-only request launches nothing.

## Steps

1. **Choose the roster.** Honor named or configured models, settings and limits. Otherwise use the strongest available frontier model per provider. Pass a model and effort on every launch, helpers included, because an agent launched without effort inherits yours. When the user names no effort, use `high` for analysts and the judge and a lower level for helpers. Map "max" or "highest" to each model's top listed level. Never pass a level the model doesn't list, because the host may silently run its default. If the tool rejects a model or setting, use a separate session or another authorized route with the same brief. Never substitute silently. A router counts as one analyst, and a routed round on another analyst's model or a non-frontier model is partial. If several distinct frontier models can't be confirmed in separate contexts, stop or label the result partial.

2. **Share the task.** Give analysts the same request, hard requirements, preferences, permitted sources and deliverable. Use blind labels. Remove roster clues, not names the question is about. Reference the evidence and distinguish observations, reports and assumptions. Choose agent types or routes with suitable access, and don't tell analysts to bypass inherited instructions. Work read-only except for permitted private handoffs. Helpers share these limits and may check a bounded question, but never write an analyst's core answer.

3. **Collect independent answers.** Ask for the answer, its grounds and uncertainty that could change it. Add structure or a soft length note only when answers must be comparable. Run in parallel or sequentially in separate contexts. Never show peers' current-round replies. Save handoffs privately if resumption matters. If any analyst can't read shared files, give every analyst the same evidence inline, collect replies yourself and disclose any loss of resumability.

4. **Resolve consequential questions.** Batch unresolved user questions early and keep working on stated reversible defaults while you wait. Never treat a default as permission. Honor requested rounds. Otherwise check a fact or seek blind critique only if the answer could change the decision. A vendor document is not a test of this client's behavior. Share material updates with active participants, ask only what changed, and proceed without stalled analysts. If no permitted check within budget can settle a decisive fact, name it and make the answer conditional on it. Don't spend against a binding limit the host can't guarantee. Ask the user or propose an option for approval.

5. **Judge the answers.** Give a fresh read-only judge the task, the anonymous answers in shuffled order, criteria, evidence and input differences, without your preferred outcome. Prefer a model no analyst ran, from another family where available, and disclose any overlap. Set its model and effort as for an analyst. The judge checks hard requirements before ranking and chooses a base on evidence, not votes or length. An unknown doesn't satisfy a hard requirement, and an unconfirmed preference isn't one. On a close call, run a second pass in reverse order. If none qualifies, name the blocker. If the judge is unavailable or declines, compare the answers yourself and label the comparison coordinator-only.

6. **Report the decision.** If a base qualifies, build one recommendation on it. Check decisive claims, including any you add. Lead with the decision, evidence, open questions with defaults, and gaps. Explain departures from the judge. Disclose the run here or in an accompanying record, inline if necessary. Cover the coordinator, every analyst, the judge and every helper. For each, give its label, type or route, requested and host-confirmed model and effort with any change between rounds, substitutions, dropouts, input differences and wall time. Give total wall time and reported cost with units, at the granularity available. Mark hidden values unknown. A launch the tool accepts doesn't confirm its settings. Close helper sessions.

## Done when

The user has one supported conclusion or a clear reason none qualifies, and can tell who contributed and what the host confirmed.
