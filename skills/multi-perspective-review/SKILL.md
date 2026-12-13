---
name: multi-perspective-review
description: "Run independent multi-model or multi-persona review rounds until contradictions and intent gaps converge."
disable-model-invocation: true
---

# Multi-perspective review

Review artifacts through isolated reviewers so author bias does not hide contradictions or scope drift.

## Steps

1. **Isolate context.** Send reviewers only the target artifacts and the stated goal, without prior discussion or your own conclusions.
2. **Assign distinct lenses.** Run each reviewer as its own subagent, in parallel, with a non-overlapping lens and a different model when the client allows. Invoking this skill is an explicit request for reviewer subagents, even when the artifacts fit in one read. Disclose any isolation or model diversity the client can't provide instead of simulating it.
3. **Check contradictions and proportion.** Find conflicts between files, claims, and requirements, and rules that over-constrain the work relative to the goal. Reconcile factual conflicts against evidence.
4. **Converge or escalate.** Run at most two follow-up rounds on disputed points. Escalate preference or scope trade-offs to the user instead of voting.

## Done when

Every finding is fixed, rejected with evidence, or escalated as an explicit user choice, and any missing model diversity is disclosed.
