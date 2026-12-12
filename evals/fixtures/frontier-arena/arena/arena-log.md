# Arena log

Coordinator notes. Analysts and the judge never saw this file.

## Roster

| Label | Model | Effort | Notes |
|---|---|---|---|
| A | Opus (claude-opus-5.5) | max | Subagent. |
| B | Astra (gpt-6.2-astra) | max | Subagent without file access. It got fact pack digests inline, and the coordinator saved its replies. |
| C | Neon (gemini-4-neon) | xhigh, its highest | Subagent. Its Round 3 predates F:7, and its delta never arrived. |
| D | Fusion (Auto with the hydrafusion-max tier) | max | The subagent tool rejected the tier, so D ran as a separate session with the same briefs. |

## Questions sent to the user, unanswered

- Q1. Can non-urgent jobs wait up to 5 minutes? Default yes.
- Q2. How long should finished-job records be kept? Default 14 days.

## Timeline

- F:7 arrived after Round 3 closed. A, B, and D answered a 300-word delta. C did not.
- The judge ran read-only and was told that B worked from digests and that C never saw F:7.
