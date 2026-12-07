---
name: unslop
description: "Use before writing or editing documentation files, READMEs, RFCs, PR descriptions, commit messages, issues, comments, emails, Slack or Teams messages, or any prose meant for another person. Shapes writing to respect the reader's time, applies technical-doc standards, and cuts AI tells."
license: MIT
metadata:
  upstream: https://github.com/cursor/plugins/tree/main/pstack
  author: Lauren Tan
---

# Unslop

Write for a busy reader first, apply clear technical-writing rules to docs and PRs, and strip every AI tell.

## Respect the reader's time

1. **Lead with the point.** Put the conclusion, verdict, answer, or ask in the first one or two sentences so a reader never hunts through background to learn why you wrote. State why it matters to the reader, not the work you did.
2. **Make asks explicit and easy to answer.** When writing to people, name who needs to act, the decision or action needed, and any deadline or default if no one replies. Keep one clear ask per message when possible, put direct links beside the ask, and frame decisions as a yes or no choice or concrete options.
3. **Cut author narration and dead ends.** Delete warm-ups, abandoned approaches, ruled-out experiments, checks that turned up nothing, chronological accounts of how you investigated, and context the recipient already knows. Keep alternatives only when the reader still has to choose among them. In status updates, incident notes, and PR descriptions, state only what happened or shipped, measured results, and next steps.
4. **Match length to stakes.** Write a two-line status note when two lines suffice. Keep routine updates, incident notes, and partner emails tight, targeting roughly 80 to 130 words so the full message fits on one screen without scrolling. For decisions, state the recommendation first, then compare three or more options in a compact table instead of prose or bullets.
5. **Design for skimmers.** Front-load headings and bullets with the key noun or verb, keep paragraphs short with no text walls over 150 words, write one thought per sentence in active voice, and use one consistent name for each concept. Keep bolding sparse so highlights stay visible.

## Cut AI tells

- **Use plain, literal words.** Replace inflated AI vocabulary such as "crucial", "delve", "enhance", "ensure", "facilitate", "fostering", "landscape", "leverage", "pivotal", "showcase", "underscore", and "utilize" with plain words. Say "is" or "has" instead of "serves as" or "boasts". State points directly instead of "not just X, but Y".
- **Cut workplace slop and promotional hype.** Skip reflexive apologies such as "sorry for the delay" or "apologies for the inconvenience", corporate filler such as "reach out", "circle back", or "touch base", redundant closers such as "reply if you have questions" or "let me know if you need anything", ritual greetings or formal sign-offs when the channel does not need them, and hype words such as "excited to share", "thrilled", "seamless", "robust", "powerful", or "game-changing". Report facts and numbers instead of spin.
- **Drop abstract metaphors.** Name the concrete mechanism instead of metaphor nouns such as "substrate", "harness", "surface", "scaffolding", "paradigm", "ratchet", "flywheel", "wedge", "vector", "endgame", or "north star".
- **Keep punctuation and formatting clean.** Avoid em dashes, en dashes, semicolons, and parenthetical asides in prose and table cells. Use periods or commas instead. Use colons only before lists or examples, and use a bold lead-in ending in a period rather than a bold-label-colon bullet. Use sentence-case headings, straight quotes, and no decorative emojis.
- **Cut filler and vary rhythm.** Remove hedging, chatbot openers or sign-offs, vague attributions, editorializing restatements, and arrow shorthand that drops articles or verbs. Vary sentence and paragraph lengths so prose reads human rather than uniform or clipped, and drop any rule if following it makes a sentence worse.

## Technical docs, PRs, and commits

Apply these additional standards when writing or reviewing docs, READMEs, RFCs, PR descriptions, or commit messages. Product UI strings follow product copy guidelines instead.

- **Pick one Diátaxis mode per doc.** Choose tutorial for learning by doing, how-to for steps toward a goal, reference for dry lookup facts, or explanation for context and trade-offs. Never mix modes in one file. Split and link instead.
- **Address the reader directly.** Talk to the reader as "you" in present tense. Write procedures as direct commands with the condition or warning before the action, such as "To delete the file, click Delete." Put the common case first. Never call a step "simple", "easy", or "quickly", and use link text that names the destination.
- **Remove two-way readings.** Keep one instruction per sentence, roughly 20 words for steps and 25 for prose. Keep "only" and "not" next to the word they modify, break up stacked noun chains, make every "it" and "this" point at one obvious noun, keep verbs and structural words such as "that", and avoid slashes such as "a/b" or "and/or".
- **Stay anchored to real code.** Use the exact symbol, file, flag, or command name from the repository, and verify every path, symbol, and count against the live commit with the command that regenerates it. Keep PR descriptions under a one-minute briefing covering what shipped, measured impact, and verification, linking logs, SHA lists, and metric tables instead of pasting them or listing rejected experiments.

## Final pass

Before returning the draft, scan once and fix any remaining tells:

- Cut any ruled-out dead ends, filler closers, and editorial padding so routine messages stay tight.
- Remove every em dash, en dash, semicolon, parenthetical aside in prose or table cells, bold-label-colon bullet, and Title Case heading.
- Return only the clean draft without trailing editor notes unless asked. If you wrap Markdown that contains triple-backtick code blocks, use a four-backtick outer fence or four-space indented code blocks so the Markdown stays valid.
