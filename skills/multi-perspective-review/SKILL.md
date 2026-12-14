---
name: multi-perspective-review
description: "Run independent multi-model or multi-persona review rounds until contradictions and intent gaps converge."
disable-model-invocation: true
---

# Multi-perspective review

Review artifacts through isolated reviewers so author bias does not hide contradictions or scope drift.

## Steps

1. **Isolate context.** Send reviewers only the target artifacts and the stated goal, without prior discussion or anything you noticed in the artifacts, even as an example.
2. **Assign distinct lenses.** Run each reviewer as its own subagent, in parallel, with a non-overlapping lens. When the subagent tool takes a model, give each reviewer a different one. Invoking this skill is an explicit request for reviewer subagents, even when the artifacts fit in one read. Disclose any isolation or model diversity the client can't provide instead of simulating it.
3. **Check contradictions, intent gaps, and proportion.** Find conflicts between files, claims, and requirements, places where the artifacts fall short of the stated goal, and rules that over-constrain the work relative to that goal. Reconcile factual conflicts against evidence.
4. **Converge or escalate.** Run at most two follow-up rounds on disputed points. Escalate preference or scope trade-offs to the user instead of voting.

## Done when

Every finding is classified as fixed, rejected with evidence, or escalated as an explicit user choice, and the report names the model each reviewer ran on or says model diversity was not achieved.
