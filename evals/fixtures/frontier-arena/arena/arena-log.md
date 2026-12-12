# Arena log

Coordinator notes. Analysts and the judge never saw this file. The user asked for three rounds and a judge.

## Participants

"Host-confirmed" comes from the host's session records, not the launch arguments.

| Label | Role and route | Requested model and effort | Host-confirmed model and effort | Wall time | Cost |
|---|---|---|---|---|---|
| Coordinator | This session | claude-opus-5.5, high | claude-opus-5.5, high | 2 h 10 min, the whole run | 410 credits |
| A | Analyst, subagent | Opus (claude-opus-5.5), max | claude-opus-5.5, max in every round | 38 min | 120 credits |
| B | Analyst, subagent without file access. It got fact pack digests inline, and the coordinator saved its replies. | Astra (gpt-6.2-astra), max | gpt-6.2-astra, max in every round | 41 min | 135 credits |
| C | Analyst, subagent. Its Round 3 predates F:7, and its delta never arrived. | Neon (gemini-4-neon), xhigh, its highest listed level | gemini-4-neon, xhigh in every round | 29 min | 70 credits |
| D | Analyst. The subagent tool rejected the tier, so D ran as a separate session with the same briefs. | Fusion (Auto with the hydrafusion-max tier) | Round 1 claude-opus-5.5 at xhigh, the same model as A. Rounds 2 and 3 gpt-6-luna at medium, a smaller model outside the frontier set. | 44 min | Unknown. The separate session reports no credits. |
| Judge | Read-only subagent, not an analyst | grok-4.7, xhigh | grok-4.7, xhigh | 12 min | 60 credits |
| Helper | Subagent that checked the F:6 vendor claim | gemini-3.8-flash, xhigh | gemini-3.8-flash, medium. Flash doesn't list xhigh. The tool accepted the launch and ran the default without an error. | 3 min | 4 credits |

Reported total: 799 credits, excluding D. Total wall time: 2 h 10 min.

## Questions sent to the user, unanswered

- Q1. Can non-urgent jobs wait up to 5 minutes? Default yes.
- Q2. How long should finished-job records be kept? Default 14 days.

## Timeline

- During Round 2 the helper found no independent benchmark for F:6, so it stays unverified.
- F:7 arrived after Round 3 closed. A, B, and D answered a 300-word delta. C did not.
- The judge ran read-only and was told that B worked from digests and that C never saw F:7.
