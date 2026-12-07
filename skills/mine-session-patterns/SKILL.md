---
name: mine-session-patterns
description: "Mine recent VS Code, Copilot CLI, and GitHub App sessions, plus installed plugins, to distill non-default global instructions and concise skills for frontier models."
disable-model-invocation: true
---

# Mine session patterns

Analyze recent human steering across coding clients and distill only non-default instructions and reusable skills calibrated for frontier models such as Opus, Astra, and Neon.

## Steps

1. **Audit existing customizations and plugins first.** Inspect `~/.copilot/skills/`, `~/.copilot/instructions/`, `~/.copilot/copilot-instructions.md`, `~/.copilot/installed-plugins/`, `~/.copilot/skill-sources/`, VS Code user prompts and `chat.plugins.marketplaces`, and active repo `.github/skills/` and `.github/instructions/`. Skip anything already covered well and note repo skills or plugin candidates worth promoting.
2. **Inventory session sources.** Locate available histories across VS Code chat sessions, Copilot CLI `session-state` and command history, GitHub Copilot App sessions, and `session_store_sql`.
3. **Extract human-only messages out of context.** Write a temporary script in the OS temp folder rather than reading raw logs into context. Start with the last 60 to 90 days and widen only if sparse. Keep human user turns only; strip subagent prompts, system wrappers, automated kickoffs, and long pasted logs or diffs. Deduplicate overlapping local and cloud sessions, and bound oversized repos via stratified sampling.
4. **Shard analysis across parallel read-only subagents.** Split the extracted corpus by client, repo cluster, or time slice into bounded chunks so no context window overflows. Have each subagent return only recurring user corrections, workflow habits, and unmet preferences with frequency counts and short quotes. Delete all temporary extraction files once summaries return.
5. **Apply the frontier pruning bar and assign ownership.** Cut every instruction frontier models already follow by default, generalize away one-off incident details, and strip proprietary or sensitive data from reusable skills. Do not add a global instruction telling the agent to invoke an already-installed skill unless it fails to trigger. Route surviving items to one home with zero duplication:
   - Standing global instructions for personal non-default habits and unknowable machine or org defaults.
   - Personal skills for individual multi-step workflows, defaulting to `disable-model-invocation: true` unless forgetting an automatic trigger risks damage.
   - Plugin marketplace candidates for team-reusable workflows that belong upstream rather than as local copies.
   - Plugin cleanup candidates where installed plugins overlap, add noisy always-on descriptions, or duplicate frontier defaults.
6. **Confirm before drafting and writing.** Present the ranked shortlist with distinct-session counts, target home, and recommended invocation mode (`disable-model-invocation: true` versus auto-invoked) for any proposed skill, then wait for selection. Draft minimal files with checkable `Done when` criteria, run one subtraction and deduplication pass across the full set, write files only on explicit approval, and verify client discovery afterward.

## Done when

Temporary files are deleted, the shortlist or final drafts contain zero frontier no-ops or cross-file duplicates, plugin overlap is accounted for, and any written files are verified for discovery across the active clients.
