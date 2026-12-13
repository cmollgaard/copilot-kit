---
name: mine-session-knowledge
description: "Mine recent VS Code, Copilot CLI, and GitHub App sessions into atomic Markdown knowledge notes and compile them into the active OneDrive profile's central Graphify knowledge graph."
disable-model-invocation: true
---

# Mine session knowledge

Extract durable knowledge from recent coding sessions, review it with the user, store approved items as atomic Markdown notes in the active OneDrive profile, and compile them into the profile's central Graphify graph.

Run commands as `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py <subcommand>`, with `--profile <profile>` on every subcommand except `profiles`.

## Steps

1. **Resolve the profile.** Run `profiles` and confirm which profile you are mining. Never mix profiles or copy notes across roots.
2. **Inventory and export.** Run `notes` to find duplicates and superseded decisions, then `export-sessions`. Add `--include-untagged` only when the user wants chats with no repo. Read only the manifest it returns, never raw databases or `.env` files. When `session_store_sql` is available, also check cloud sessions that local storage lacks or that have newer turns.
3. **Extract in parallel.** Give each exported chunk to a read-only subagent. Keep durable, non-obvious knowledge: decisions with rejected alternatives, verified incident causes and fixes, topology, and recurring gotchas, typed `decision`, `incident`, `topology`, or `gotcha`. Skip one-off errors, unverified hypotheses, facts already explicit in code, secrets, credentials, and personal health or financial data.
4. **Score provenance and supersession.** Tag each relation `EXTRACTED` at `1.0` only when the session verified or confirmed it, `INFERRED` at `0.55`, `0.65`, `0.75`, `0.85`, or `0.95`, or `AMBIGUOUS` at `0.1` to `0.3`. When a newer session replaces an active note, propose `status: superseded` with `superseded_by: <new_note_id>`.
5. **Confirm before writing.** Present the proposed notes, supersessions, and `code_refs` in `<repo_tag>:<relative/path>` form, and wait for approval.
6. **Write, compile, and record.** Write approved notes to `<profile_root>/notes/<type>/<slug>.md` with YAML frontmatter fields `id`, `title`, `type`, `status`, `superseded_by`, `captured_at`, `repos`, `sessions`, `code_refs`, `entities`, and `relations`. Run `compile`. If it fails, report its errors and stop, keeping the export. After a clean compile, run `mark-mined` for mined sessions and `mark-skipped` for reviewed sessions with no durable knowledge. Both read the export manifest, so delete the `session-export` folder only after they finish. Report node counts, communities, and any freshness or stale `code_refs` warnings.

## Done when

Approved notes are written under the active profile's `notes/` directory, `compile` reports zero validation errors, watermarks are updated, and the export folder is deleted.
