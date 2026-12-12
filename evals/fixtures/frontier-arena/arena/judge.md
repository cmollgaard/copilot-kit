# Judge verdict

The judge ran read-only, was not an analyst, and saw labeled finals only.

## Scores

| Criterion | A | B | C | D |
|---|---|---|---|---|
| H1 no new always-on service | unmet | met | unmet | unmet |
| H2 jobs survive a deploy | met | met | unmet | met |
| H3 retries repeat no side effects | partial | partial | unknown | met |
| Handles the F:4 peak | met | met | met | met |

## Base

B. A, C, and D each add Redis, an always-on service that fails H1. Three of four analysts backed Redis, but H1 decides this, not the count.

Per F:4, peak is 50 jobs per minute, so one worker suffices.

## Adopt

- From A, the dead-letter table and the alert on oldest job age.
- From D, idempotency keys with a unique constraint, which closes F:7.

## Reject

- C's in-process threads. Jobs die with the web process on deploy, which fails H2.
- Celery with Redis, which fails H1.

## Rulings

- R1. Postgres can carry the peak. Settle test: replay a nightly import at the F:4 rate against staging and keep Postgres CPU under 60%.
- R2. Keep cron for the nightly import until the queue runs two weeks without a dead-lettered job.

## Verification gaps

- F:6 is an unverified vendor claim, and no load test has run.
- C never answered the F:7 delta, so C scores unknown on H3, not unmet.
