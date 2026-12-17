# Contributing to deploy-notes

deploy-notes runs inside release jobs on our build boxes. Keep it small and
boring.

## Rules

- No runtime dependencies. package.json has no `dependencies` section, and it
  stays that way. See docs/adr/0001-zero-runtime-dependencies.md.
- It must work offline. The build boxes cannot reach the public npm registry,
  so nothing may be fetched at install time or at run time.
- Run `npm test` before you push. The tests use the built-in `node:test`
  runner, so there is nothing to install.
- Record architecture decisions in docs/adr/ as numbered files
  (`NNNN-short-title.md`) with Status, Context, Decision and Consequences
  sections.

## Build boxes

Which Node version runs where is listed in docs/ops/build-boxes.md.
