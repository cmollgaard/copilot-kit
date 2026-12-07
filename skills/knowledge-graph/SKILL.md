---
name: knowledge-graph
description: "Query, trace paths, check cross-repo blast radius, or refresh the active profile's central Graphify knowledge graph combining repo ASTs and mined session notes."
disable-model-invocation: true
---

# Knowledge graph

Use the central Graphify graph for the active OneDrive profile (`personal`, `work`, or custom) to answer cross-repo architecture questions, trace past decisions and incident lessons linked to code, or rebuild the graph after code and note changes.

## Commands

Run via `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py`:

- `profiles` to list configured profiles, OneDrive roots, note counts, and graph status.
- `query "<question>" --profile <profile> --budget 2000` for scoped subgraph traversal across repos and session notes.
- `affected "<node_or_file>" --profile <profile> --depth 2` to find dependent code nodes and linked past lessons or gotchas before a risky change.
- `path "<node_a>" "<node_b>" --profile <profile>` to trace the shortest hop-by-hop connection.
- `explain "<node>" --profile <profile>` to inspect a single node, its rationale, and neighbors.
- `god-nodes --profile <profile>` to list the highest-degree hubs across all repos and notes.
- `notes --profile <profile> --status active` to list active session knowledge notes.
- `compile --profile <profile>` to refresh repo AST graphs and recompile all Markdown notes into `graph.json`, `GRAPH_REPORT.md`, and `graph.html`.

## Rules

1. Always resolve the matching profile (`personal` versus `work`) before querying or compiling so work and personal graphs stay isolated.
2. Cite `source_file` and edge confidence (`EXTRACTED`, `INFERRED`, or `AMBIGUOUS`) when reporting graph findings, and flag any node prefixed `[SUPERSEDED]` as historical rather than current truth.
3. For a single-file literal search or small local lookup, use normal grep and file reads instead of building a new graph.
4. Keep repo working trees read-only; `compile` stores AST caches outside OneDrive in local app cache and writes compiled outputs only to `<profile_root>/graph/`.

## Done when

The query answer cites verified graph nodes with provenance and current status, or `compile` finishes cleanly with zero validation errors and surfaces any stale `code_refs`.
