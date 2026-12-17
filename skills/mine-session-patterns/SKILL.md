---
name: mine-session-patterns
description: "Mine recent VS Code, Copilot CLI, and GitHub App sessions, plus installed plugins, to distill non-default global instructions and concise skills for frontier models."
disable-model-invocation: true
---

# Mine session patterns

Analyze recent human steering across coding clients and keep only the instructions and skills that change what a frontier model does by default.

## Steps

1. **Audit what exists.** Inspect `~/.copilot/skills/`, `~/.copilot/instructions/`, `~/.copilot/copilot-instructions.md`, `~/.copilot/installed-plugins/`, `~/.copilot/skill-sources/`, VS Code user prompts and `chat.plugins.marketplaces`, and the active repo's `.github/skills/` and `.github/instructions/`. Skip anything already covered well, and note which repo skills or plugins are worth promoting.
2. **Extract human turns out of context.** Cover the available histories in VS Code chat sessions, Copilot CLI `session-state` and command history, GitHub Copilot App sessions, and `session_store_sql`. Use a temporary script in the OS temp folder instead of reading raw logs into context. Keep human turns only, and drop subagent prompts, system wrappers, automated kickoffs, and pasted logs or diffs.
3. **Analyze in parallel shards.** Split the corpus so no context window overflows. Have read-only subagents return recurring corrections, habits, and unmet preferences with distinct-session counts and short quotes. Delete the temporary files when the summaries return.
4. **Prune and route.** Cut anything frontier models already do by default, generalize one-off incidents, and strip proprietary or sensitive data from reusable skills. Never add a global instruction to invoke an installed skill unless the user confirms that skill fails to trigger. Route each survivor to exactly one home:
   - Global instructions for non-default personal habits and machine or org defaults a model can't know.
   - Personal skills for individual multi-step workflows, with `disable-model-invocation: true` unless a missed automatic trigger risks damage.
   - Plugin marketplace candidates for team-reusable workflows.
   - Plugin cleanup for installed plugins that overlap, add noisy always-on descriptions, or duplicate frontier defaults.
5. **Confirm, then write.** Present the ranked shortlist with distinct-session counts, target home, and draft wording for each new item. Count a session only when the user's own words in it show the pattern. Keep habits an existing customization already covers off the shortlist, even when agents ignored them, and name each in one line with a check to run. For each proposed skill, include checkable `Done when` criteria and its invocation mode, either `disable-model-invocation: true` or auto-invoked. Wait for selection, write files only on explicit approval, then verify that the active clients discover them.

## Done when

Temporary files are deleted, the shortlist and written files have no frontier no-ops or cross-file duplicates, plugin overlap is accounted for, and written files are discoverable in the active clients.
