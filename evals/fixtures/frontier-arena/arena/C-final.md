# Analyst C, final register

1. Celery with a Redis broker, same as A. Evidence F:4.
2. Run the smallest jobs on threads inside the web process to avoid a separate worker deploy. Evidence F:1.
3. Retries use Celery autoretry with exponential backoff.

Would change my mind: proof that Redis adds operational load the team can't carry.
