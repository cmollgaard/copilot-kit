---
name: staged-ops
description: "Staged diagnostics and live changes for infrastructure, machines, networks, and deployed services. Use when troubleshooting or modifying a live environment where a bad step can break access or state."
---

# Staged ops

Diagnose and modify live environments in verified stages so reversible prep finishes before any disruptive step.

## Steps

1. **Pin exact scope.** Confirm the symptom, the affected host or user, and the failing layer before proposing changes.
2. **Capture baseline state.** Inspect live logs, configs, versions, and health before changing anything.
3. **Stage reversible prep first.** Finish and verify non-disruptive preparation before any disruptive step.
4. **Gate disruptive steps.** A step is disruptive if it can interrupt service, cut access, or lose data, whatever stage it is in. Get explicit approval before each one, and give each one a rollback path. Give the user a short checklist for steps they run outside the session.
5. **Verify live recovery.** After each disruptive step, re-check live state, connectivity, and logs against the baseline.

## Done when

Post-change live checks confirm the target behavior against the baseline. The final reply says what changed, how the live checks verified it, how to roll back each live change, and what remains unverified.
