---
name: blast-radius
description: "Find what a change could break somewhere else before it ships, beyond the diff, and prove the one fact it's safe because of by running real code instead of writing it up. Use for 'blast radius of X', 'what could this break', or reviewing a small diff you don't trust."
disable-model-invocation: true
license: MIT
metadata:
  upstream: https://github.com/cursor/plugins/tree/main/pstack/skills/blast-radius
  author: Lauren Tan
---

# Blast radius

Find what a change breaks outside its diff before it ships. Listing callers is the easy part. The job is the breakage a symbol search misses, such as data contracts, runtime ordering, dependency versions and patches, and other readers of the same data.

## Rules

- Find the one or two facts the change's safety depends on, and prove them by running real code. A convincing writeup is not proof.
- Say how far each safety fact got, and call it unproven below level 4:
  1. Asserted.
  2. Cited at a real `file:line` or in the library's source.
  3. Shown unreachable by walking the failure path step by step.
  4. Run in a script or test that calls the real code and fails loudly if the fact is wrong.
  5. Reproduced in the running app.
- Cite real `file:line` locations. A search that finds nothing is a finding. Never invent a caller or an API.
- For a large or wide change, add isolated reviews from other models, or recommend `/multi-perspective-review`.

## Hand back

- **What it does.** What changed, including behavior the diff doesn't spell out.
- **Safety fact.** The fact the change is safe because of, its proof level, and the proof output, or unproven.
- **Risks.** Only real ones. Each names how it breaks, the `file:line`, likelihood and cost, and how to check. Call a risk unproven unless you ran it, and paste proof output for the ones that matter.
- **Cleared.** What you checked, why it's fine, and its proof level.
- **Before you merge.** The cheapest test or repro for each real risk, pasted as code the user can run.

Write it through `unslop`, and strip private details before it goes anywhere public.
