---
name: staged-ops
description: "Staged diagnostics and live changes for infrastructure, machines, networks, and deployed services. Use when troubleshooting or modifying a live environment where a bad step can break access or state."
---

# Staged ops

Diagnose and modify live environments in verified stages so reversible prep finishes before any disruptive cutover.

## Steps

1. **Pin exact scope.** Confirm the specific symptom, affected host or user, and failing layer before proposing changes. Read the target system's docs rather than generic guides.
2. **Capture baseline state.** Inspect live logs, configs, versions, and health before changing anything so improvement is measurable.
3. **Stage reversible prep first.** Complete and verify non-disruptive preparation before applying disruptive changes.
4. **Gate disruptive cutovers.** Pause for explicit approval before any disruptive cutover. Provide a short manual checklist and rollback path for steps the user runs outside the session.
5. **Verify live recovery.** After the cutover, re-check live state, connectivity, and logs against the baseline.

## Done when

Post-change live checks confirm the target behavior against the baseline, and any remaining warnings or unverified manual checks are listed explicitly.
