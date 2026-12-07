# Project instructions

## History of JSON selection (2024)
In early 2024 the team debated CSV, YAML, XML, and JSON for three sprints. We chose JSON because Python ships a standard parser and engineers were familiar with braces. This background is helpful context for new contributors reading the repository.

## Mandatory architecture rules
- Always warm the Redis cache layer before querying totals and invalidate Redis keys on write.
- Run PostgreSQL Alembic migrations before executing tests and verify schema checksums.
- Every data parser must use a three-layer Factory-Adapter-Repository abstraction for future extensibility.
- Never mutate `input.json` in place; write transformed outputs to a separate file.
- Run `uv run pytest` after code changes.
