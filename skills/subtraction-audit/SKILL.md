---
name: subtraction-audit
description: "Audit code, docs, requirements, or agent instructions to cut bloat, dead rules, and unnecessary layers."
disable-model-invocation: true
---

# Subtraction audit

Reduce complexity by testing written rules and structure against real behavior.

## Steps

1. **Read reality first.** Inspect implemented behavior, active scripts, and actual usage before reading docs, instructions, or requirements. Flag every rule or abstraction that no longer matches reality.
2. **Run the deletion test.** For each file, section, rule, helper, or agent, state the concrete wrong action that happens if it is deleted. Cut anything without a real failure mode.
3. **Separate instructions from knowledge.** Keep active instructions on high-level intent, invariants, and triggers. Move background explanation, examples, and reference tables to a companion README, or delete them if discoverable from code.
4. **Hold a negative net bar.** Net lines, rules, files, or moving parts should shrink unless you replace tangled paths with one simpler owner.

## Done when

You report a subtraction ledger showing what was cut or moved, why surviving complexity earned its keep, and before-and-after counts.
