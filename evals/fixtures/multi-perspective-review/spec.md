# Weekly CSV exporter spec

Goal: Tiny single-file CLI that exports weekly CSV reports from local JSON files.

Requirements:
- API tokens expire after 15 minutes with no refresh mechanism.
- All runtime configuration lives in `config.toml`.
- Zero external runtime dependencies (Python standard library only).
- Every internal helper function must be wrapped in a dedicated class and documented with UML diagrams before merge.
