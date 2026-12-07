---
name: ship-and-verify
description: "Finish work cleanly: audit owned diff, sync upstream target, reconcile trackers, and report real verification state."
disable-model-invocation: true
---

# Ship and verify

Close out a task with clean git scope, synced upstream state, and an honest verification report.

## Steps

1. **Audit owned changes.** Inspect `git status` and diff so only this task's files enter the commit, and note any untouched concurrent edits.
2. **Polish modified prose.** Apply `unslop` to user-facing docs, guides, or PR text changed in this task.
3. **Check upstream and target branch.** Check whether `origin/main` moved before pushing or merging, and confirm feature branch versus `origin/main` if unstated.
4. **Reconcile trackers.** Check linked GitHub issues or project records and update or list remaining work.

## Done when

Return one compact block listing commit SHA, branch and push state, exact checks run, live or host gates still unverified, and untouched files or open follow-ups.
