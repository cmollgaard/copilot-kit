---
name: mine-session-knowledge
description: "Mine recent VS Code, Copilot CLI, and GitHub App sessions into atomic Markdown knowledge notes and compile them into the active OneDrive profile's central Graphify knowledge graph."
disable-model-invocation: true
---

# Mine session knowledge

Extract durable declarative knowledge from recent coding sessions, review it with the user, store approved items as atomic Markdown notes in the active OneDrive profile, and compile them with repo AST graphs into one central Graphify graph.

## Steps

1. **Resolve the active profile.** Run `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py profiles` to verify configured profiles (`personal`, `work`, or custom) and confirm which profile is being mined. Never mix work and personal profiles or copy notes across roots.
2. **Inventory existing notes.** Run `knowledge_graph.py notes --profile <profile>` so you can detect duplicates, refinements, and superseded decisions before extracting new ones.
3. **Export unmined sessions out of context.** Run:
   `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py export-sessions --profile <profile> --days 30`
   Add `--include-untagged` only when the user wants general non-repo chats included. Inspect only the returned manifest summary; never load raw databases or `.env` files into context. When `session_store_sql` is available, also check recent cloud sessions that may be absent from local SQLite or hold newer turns from other machines.
4. **Shard extraction across parallel read-only subagents.** Assign each exported `chunk_NN.md` file in the local cache to a parallel read-only subagent. Have each subagent extract only durable, non-obvious knowledge:
   - Architectural decisions and rejected alternatives (`type: decision`)
   - Verified incident root causes and fixes (`type: incident`)
   - Service, host, or cross-repo topology (`type: topology`)
   - Recurring tool, model, or platform gotchas (`type: gotcha`)
   Skip one-off typos, unverified hypotheses, transient errors, secrets, credentials, personal health or financial data, and facts already explicit in code.
5. **Check provenance and supersession.** Tag every relation `EXTRACTED` with score `1.0` only when verified or explicitly confirmed in the session, `INFERRED` with score `0.55`, `0.65`, `0.75`, `0.85`, or `0.95` for strong inferences, or `AMBIGUOUS` with score `0.1` to `0.3` for uncertain links. If a newer session replaces an existing active note, propose marking the older note `status: superseded` with `superseded_by: <new_note_id>`.
6. **Confirm before writing.** Present the proposed new notes, supersessions, and `code_refs` (`<repo_tag>:<relative/path>`) to the user and wait for approval.
7. **Write notes, compile the central graph, and advance watermarks.** Write approved atomic `.md` files under `<profile_root>/notes/<type>/<slug>.md` using YAML frontmatter (`id`, `title`, `type`, `status`, `superseded_by`, `captured_at`, `repos`, `sessions`, `code_refs`, `entities`, `relations`). Run:
   - `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py compile --profile <profile>`
   - `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py mark-mined --profile <profile> <session_ids...>`
   - `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py mark-skipped --profile <profile> --reason personal-only <session_ids...>` for reviewed sessions with no durable knowledge
   Delete the temporary `session-export` folder in local cache once compilation succeeds, and report node counts, communities, repo freshness warnings, and any stale `code_refs` warnings.

## Done when

Approved notes are written cleanly under the active profile's OneDrive `notes/` directory, the central `graph.json` and `GRAPH_REPORT.md` compile with zero validation errors and zero cross-profile leaks, watermarks are updated, and temporary export chunks are deleted.
