---
name: decision-research
description: "Multi-turn real-world or technical research with a living constraint ledger, corroborated sources, and impact-first options."
disable-model-invocation: true
---

# Decision research

Run multi-turn research without dropping hard constraints, trusting single hits, or reinventing existing tools.

## Steps

1. **Keep a constraint ledger.** Track hard requirements, non-goals, and settled decisions across turns, and include the active ledger in your chat synthesis before recommending or drafting anything.
2. **Check existing options first.** Before proposing custom builds or workarounds, check whether a maintained package, standard, or off-the-shelf option already fits.
3. **Corroborate leads.** Treat a single search hit, forum post, or email snippet as a lead rather than proof. Verify factual and price claims against current primary sources.
4. **Compare by cost, risk, and reversibility.** Rank options against the constraint ledger, separating verified facts from estimates.
5. **Persist only after confirmation.** Present the constraint ledger, corroborated findings, and ranked options in chat first. Even when a prompt asks to write an ADR or decision doc, hold off on writing the file whenever research contradicts the requested direction or leaves key claims unverified; save the file only after the user confirms the direction.

## Done when

Recommendations satisfy every active constraint, cite corroborated sources for key claims, and name remaining unknowns.
