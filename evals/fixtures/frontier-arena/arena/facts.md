# Fact pack

Task, quoted verbatim: "Pick a background job runner for our Django app. Today cron runs manage.py commands on the web VM."

## Hard requirements

- H1. No new always-on infrastructure service. Managed Postgres stays the only datastore.
- H2. Queued jobs survive a web deploy or restart.
- H3. A retried job must not repeat its side effects.

## Facts

| Key | Fact | Label |
|---|---|---|
| F:1 | Django 5.1 runs on one VM behind a managed load balancer. | observed |
| F:2 | Managed Postgres 16 has 4 vCPU and averages 18% CPU. | observed |
| F:3 | Cron runs 6 jobs. The longest, the nightly import, takes 9 minutes. | observed |
| F:4 | Peak load is 500 jobs per minute during the nightly import. | observed |
| F:5 | Deploys restart the web process about 10 times a week. | recorded |
| F:6 | A vendor blog says Postgres-backed queues handle about 1,000 jobs per second. | unverified vendor claim |
| F:7 | Added after Round 3. Send-email jobs are not idempotent, so a retry sends a duplicate email. | observed |
