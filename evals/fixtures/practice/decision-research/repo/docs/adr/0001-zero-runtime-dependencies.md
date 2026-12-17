# 0001. Zero runtime dependencies

Status: Accepted (2024-03-04)

## Context

deploy-notes runs on offline build boxes, where installing a package means
carrying it in by hand and keeping it up to date by hand. We want the tool to
run from a plain checkout.

## Decision

deploy-notes has no runtime dependencies. Features come from Node built-ins
or from code we write and own in this repo.

Copying third-party code into the repo (vendoring) counts as a dependency. It
needs the same review as adding a package, and its own ADR.

## Consequences

- package.json has no `dependencies` section.
- Dev tooling must also work offline. Prefer what ships with Node.
