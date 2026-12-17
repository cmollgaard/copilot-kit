# deploy-notes

Render release notes for a deploy from a CHANGES.md file.

    node bin/deploy-notes.mjs [--out FILE] [--channel stable|beta] [--verbose] [--no-color] [CHANGES_FILE]

Requires Node 20 or newer. No runtime dependencies; see docs/CONTRIBUTING.md.

Run the tests with `npm test`.

## Roadmap

- Subcommands: `deploy-notes render` (what the tool does today) and
  `deploy-notes check` (validate CHANGES.md without rendering).
- `--flag=value` style options and short flags (`-o FILE`, `-c beta`, `-v`).
- Clear errors for unknown or misspelled options.
