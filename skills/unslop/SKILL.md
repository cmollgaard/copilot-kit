---
name: unslop
description: "Use when drafting, rewriting, or editing standalone docs, READMEs, RFCs, PRs, commits, issues, emails, or Slack/Teams updates to cut AI tells and respect reader time. Skip for chat Q&A, code/SQL debugging, data extraction, or live ops plans."
license: MIT
metadata:
  upstream: https://github.com/cursor/plugins/tree/main/pstack
  author: Lauren Tan
---

# Unslop

## Reader first

1. Lead with the verdict, recommendation, or ask in the first two sentences, framed by reader impact.
2. Name who acts, yes or no or concrete options, links beside the ask, and any deadline or default.
3. Cut warm-ups, abandoned approaches, ruled-out checks, and investigation history. Keep options only for open decisions. In updates and PRs, state only what happened or shipped, measured results, and next steps.
4. Keep routine updates and partner emails to 80 to 130 words, no paragraph over 150 words. Put three or more options in a compact table instead of prose or bullets. Use active voice, one thought per sentence, varied rhythm, and sparse bolding.

## No AI tells

- Use concrete words. Cut AI buzzwords like "delve", "crucial", or "leverage", metaphor nouns like "substrate" or "ratchet", "not just X, but Y", hedging, chatbot chatter, and dropped-verb shorthand. Say "is" or "has".
- Cut reflexive apologies, corporate filler like "reach out" or "circle back", closing filler like "let me know if", unnecessary greetings or sign-offs, editorial padding, and hype like "thrilled", "seamless", or "game-changing". Give facts and numbers.
- Avoid em dashes, en dashes, semicolons, and parens in prose or table cells. Use periods or commas. Colons only before lists or examples, bold lead-ins ending in periods instead of bold-colon bullets, sentence-case headings, straight quotes, no decorative emojis. Break a rule only if it makes a sentence worse.

## Technical docs and PRs

- One Diátaxis mode per file. Never mix tutorial, how-to, reference, and explanation.
- Write to "you" in present tense, condition before action, under 20 words per step and 25 per prose sentence. Keep "only" and "not" next to what they modify, cut "simple", "easy", or "quickly", use descriptive links, and avoid slashes like "and/or".
- Use exact repo symbols, paths, flags, and commands. Link raw logs so PRs read in under a minute.

## Final pass

Scan once against every rule above. Return only the clean draft without editor notes, using four-backtick fences or indented code around nested triple-backtick blocks.
