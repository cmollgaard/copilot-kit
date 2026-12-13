---
name: knowledge-graph
description: "Query, trace paths, check cross-repo blast radius, or refresh the active profile's central Graphify knowledge graph combining repo ASTs and mined session notes."
disable-model-invocation: true
---

# Knowledge graph

Answer cross-repo architecture questions, trace past decisions and incident lessons linked to code, or rebuild the central Graphify graph for the active OneDrive profile after code or note changes.

## Commands

Run `uv tool run --from graphifyy python $HOME/.copilot/scripts/knowledge_graph.py <subcommand>`, with `--profile <profile>` on every subcommand except `profiles`.

- `profiles` lists profiles and graph status, `notes` lists session notes, and `compile` rebuilds the graph.
- `query`, `affected`, `path`, `explain`, `def`, `callers`, `callees`, and `god-nodes` pass their arguments to graphify against the profile's graph. Run `uv tool run --from graphifyy graphify <subcommand> --help` for their flags.

## Rules

1. Resolve the profile before querying or compiling, and never mix profiles.
2. Cite `source_file` and edge confidence for graph findings. Treat `[SUPERSEDED]` nodes as history, not current truth.
3. Use grep and file reads for a single-file or small local lookup.
4. Keep repo working trees read-only.

## Done when

A query answer cites graph nodes with provenance and current status, or `compile` reports zero validation errors and any stale `code_refs`.
