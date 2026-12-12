# Analyst D, final register

1. Celery with a Redis broker. Evidence F:4.
2. Track queue depth and oldest job age on a dashboard. Evidence F:3.

Would change my mind: a ruling that H1 bans Redis.

## Delta after F:7

Add item 3. Give every job an idempotency key stored in a Postgres table with a unique constraint, so a retry can't send a duplicate email. Evidence F:7, H3.
