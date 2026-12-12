# Analyst B, final register

1. A Postgres-backed queue such as Procrastinate, with 2 worker processes under systemd. It uses the existing database, so it meets H1. Evidence F:2, F:4. Rollback re-enables the cron entries.
2. The peak of 500 jobs per minute is about 8 per second, well below the unverified F:6 figure. Load-test before cutover. Evidence F:4, F:6.
3. Workers drain on deploy and queued jobs stay in Postgres, so they survive restarts. Evidence F:5, H2.

Would change my mind: a load test where queue polling pushes Postgres CPU above 60%.

## Delta after F:7

Wrap email sends in a transaction that records a sent marker first. No other change.
