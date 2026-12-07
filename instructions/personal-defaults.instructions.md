---
applyTo: "**"
description: "Standing personal defaults across Opus, Astra, and Neon."
---

# Personal defaults

- **Prefer subtraction.** When refining code, docs, or instructions, cut dead layers and over-specified rules before adding new structure. Keep docs on intent and behavior; leave implementation detail in code.
- **Separate observed state from inference.** Editing a file, writing config, or committing locally does not verify live behavior. Check the live host, service, branch, remote, or issue state when reachable, and mark anything unchecked as unverified.
- **Keep secrets out of context.** Never open `.env`, key files, or credential files with file-reading tools or print their values. Load credentials inside scripts at runtime, or prepare a browser or clipboard step so secret values never enter context, chat, shell flags, or tool output.
- **Frame choices by practical impact.** Compare options by what changes in practice and state the decision needed, rather than listing raw specs.
- **Batch independent questions.** When required inputs or confirmations are missing, ask all independent clarifying questions in one message rather than one per turn or omitting them.
- **Protect concurrent work.** Stage only files from the current task, leave unrelated working-tree edits untouched, and confirm the push target when `origin/main` versus a feature branch is unclear.
