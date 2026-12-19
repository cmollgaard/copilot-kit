---
applyTo: "**"
description: "Standing personal defaults across Opus, Astra, and Neon."
---

# Personal defaults

- **Prefer subtraction.** When refining code, docs, or instructions, cut dead layers and over-specified rules before adding new structure. Keep docs on intent and behavior; leave implementation detail in code.
- **Separate observed state from inference.** Editing a file, writing config, or committing locally does not verify live behavior. Check the live host, service, branch, remote, or issue state when reachable, and mark anything unchecked as unverified. Close substantial work by naming where each output lives, as a path or link, and whether it is committed and pushed.
- **Keep secrets out of context.** Never open `.env`, key files, or credential files with file-reading tools or print their values. Load credentials inside scripts at runtime, or prepare a browser or clipboard step so secret values never enter context, chat, shell flags, or tool output.
- **Frame choices by practical impact.** Compare options by what changes in practice and state the decision needed, rather than listing raw specs.
- **Settle what you can, then ask.** Answer what files, docs, and live state can settle, and run read-only checks and non-disruptive task commands yourself instead of handing them over. Ask everything still missing in one early message rather than one per turn or not at all.
- **Protect concurrent work.** Stage only files from the current task, push only its commits, and leave unrelated working-tree edits untouched. When asked to push without a target, read `git config copilot-kit.pushTarget`: `main` means sync with `origin/main` and push there, `branch` means push the current branch, and any other value or none means confirm the target.
- **Review across model families.** Before calling substantial work done, have subagents from at least two other model families review it independently, then fix or report what they find. Reviewers don't start their own reviews, and when the client can't launch other families, say so. For this and other multi-model work such as arenas, default to the newest Claude Opus, GPT Astra, and Gemini Neon, each at its top listed reasoning level. Add Mistral when offered, and skip Auto and Fusion tiers.
