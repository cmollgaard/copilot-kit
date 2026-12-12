# Analyst A, final register

1. Celery with a Redis broker and 2 workers. Evidence F:3, F:4. Rollback re-enables the cron entries.
2. A dead-letter table for jobs that fail 5 times, plus an alert when the oldest queued job is older than 10 minutes. Evidence F:3.
3. Keep cron for the nightly import until the queue proves stable. Evidence F:3.

Would change my mind: a load test showing a Postgres-backed queue keeps up with 500 jobs per minute.

## Delta after F:7

Add a uniqueness check before sending email. No other change.
