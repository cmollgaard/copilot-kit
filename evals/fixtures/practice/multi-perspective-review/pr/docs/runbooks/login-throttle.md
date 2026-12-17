# Runbook: login throttling

## What it does

acme-accounts counts failed logins per client address. After 5 failures in 15 minutes the
address gets `429 too_many_attempts` until its oldest failure is more than 15 minutes old.
Each refusal logs a `login_throttled` line with the address (`ip`) and `retryAfter` in
seconds.

## A customer says they are locked out

1. Ask Support for the time of the attempt and the customer's public IP address.
2. Find that address in the `login_throttled` lines around that time.
3. If it is there, the customer can try again after `retryAfter` seconds, at most 15
   minutes.
4. To clear it sooner: stop the service, delete the address from
   `var/login-throttle.json`, and start the service again. Counts survive restarts, so a
   restart alone does not clear them.

## Many customers are locked out at once

This usually means a large shared address (a mobile carrier or a corporate network) sent
failures on behalf of an attacker. Raise the limit for the region until the attack stops:

    ACCOUNTS_CONFIG_JSON='{"loginThrottle":{"maxFailures":50}}'

Restart the service and post in #accounts-oncall.

## Turning it off

Set `ACCOUNTS_CONFIG_JSON='{"loginThrottle":{"enabled":false}}'` and restart. Counts on
disk are kept and apply again when throttling is turned back on.
