---
name: frontier-arena
description: "Have several frontier models at max reasoning solve the same open task, debate blind across rounds, and converge through an independent judge on one evidence-backed synthesis."
disable-model-invocation: true
---

# Frontier arena

Several frontier models work on one task independently, critique each other blind, and converge through an independent judge on one proposal backed by evidence.

## Steps

1. **Set the roster.** Use the models the user names, or else the strongest model from each provider the client offers. Pass each model and its highest supported reasoning effort explicitly. If the subagent tool rejects a model or tier, run that analyst as a separate session with the same brief or report it unavailable. Never swap in another model without saying so. You coordinate and do not analyze, so every analyst runs as its own agent, including one on your model.
2. **Keep analysts blind.** Label each analyst with a letter, starting at A. Keep model names out of every file another analyst or the judge reads. Start every brief with the user's request quoted verbatim, and give each round a fixed output format and word cap. Analysts stay read-only, run in parallel, and never open another analyst's file from the same round. Save every brief and reply in session artifacts, not the repo, so the arena can resume after context compaction. Don't hold a round for a stalled analyst. Record the dropout or late entry instead.
3. **Build one fact pack.** Gather records and live read-only data once and give each fact a citable key. Label each fact observed, recorded, inferred, or unverified vendor claim. Missing data is unknown, not negative. Check an analyst's factual claim before adding it. If an analyst can't read shared files, paste digests inline, save its replies yourself, and record the asymmetry.
4. **Round 1a, questions.** Each analyst returns up to eight questions with why each matters, whether it blocks, and a default answer, plus headline risks and evidence gaps. Answer what records and live data settle. Send the rest to the user in one batch as soon as the first analysts report. Without a reply, proceed on the defaults and carry them as open decisions.
5. **Round 1b, proposals.** Each analyst returns a ranked register. Every item has evidence keys, severity, fix, effort, rollback, and a verification test.
6. **Round 2, blind critique.** Analysts critique each other's registers by evidence, not vote, and request missing evidence. Add fetched evidence to the fact pack as an addendum. Check contested vendor or external claims in a separate research pass and mark each verified, partial, conflicting, or unverified.
7. **Round 3, final positions.** Brief each analyst with the contested points and a table of current stances, marked as a summary, not a ruling. Each returns a final ranked register and, per contested point, the evidence that would change its mind. When evidence arrives late, send a delta of about 300 words instead of rerunning the round.
8. **Judge independently.** Launch a read-only judge that was not an analyst. Give it the task, hard requirements, criteria, contested points, labeled finals, and which analyst saw which evidence, so it doesn't penalize an analyst for evidence it never saw. Leave out your own preference. The judge scores each final met, partial, unmet, or unknown per criterion and picks a base that passes every hard requirement. Unknown doesn't count as a pass. It lists ideas to adopt or reject with sources and rules on each contested point with a test that would settle it. If no judge can run, do the comparison yourself and label it coordinator-only.
9. **Synthesize on the judge's base.** Check the judge's factual claims against the fact pack before repeating them. Write one proposal with adopted ideas and their sources, rejected ideas with reasons, rulings, open decisions with defaults, and verification gaps. Explain any departure from the judge. Close with how the arena ran, covering the label-to-model mapping, effort settings, substitutions, dropouts, and input asymmetries. Write it through `unslop`, then close helper sessions.

## Done when

One synthesis on the judge's base cites evidence for every ruling, lists open decisions with defaults and verification gaps, reveals the model mapping only there, and discloses every substitution, dropout, and input asymmetry.
