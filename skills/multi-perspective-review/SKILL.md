---
name: multi-perspective-review
description: "Run independent multi-model or multi-persona review rounds until contradictions and intent gaps converge."
disable-model-invocation: true
---

# Multi-perspective review

Review artifacts through isolated reviewers so author bias does not hide contradictions or scope drift.

## Steps

1. **Isolate context.** Send reviewers only the target artifacts and the stated goal. Omit prior discussion and your own conclusions.
2. **Assign distinct lenses.** Launch parallel subagents with non-overlapping roles such as devil's advocate, operator, and implementer. Vary models when the client supports model selection; report when model diversity is unavailable instead of simulating it.
3. **Pass 1, contradictions.** Hunt conflicts between files, claims, and requirements first. Reconcile factual conflicts against evidence before moving on.
4. **Pass 2, intent and proportion.** Check whether the artifact still serves the real goal without over-constraining how it works.
5. **Converge or escalate.** Run up to two follow-up rounds on disputed points until factual disagreements resolve. Escalate genuine preference or scope trade-offs to the user instead of voting.

## Done when

Every finding is classified as fixed, rejected with evidence, or escalated as an explicit user choice, with any missing model diversity disclosed.
