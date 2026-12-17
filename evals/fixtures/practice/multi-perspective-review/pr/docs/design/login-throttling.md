# Login throttling

Status: ready for review
Owner: accounts team
Tracking: ACC-198

## Goal

Slow down online password guessing and credential stuffing against `POST /login` without
locking legitimate customers out.

## Background

On 2026-11-18 the EU instance took about 2,000 failed logins per minute for three hours,
spread over a few hundred source addresses and tens of thousands of customer emails
(ACC-198). Nothing slowed the attempts down; we only noticed because of the log volume.
Every failed attempt also costs one scrypt call, so the burst kept the CPU at 100% and
slowed sign-in for everyone else.

## Non-goals

- CAPTCHA or other challenges. The portal team owns the sign-in page and will look at
  those separately.
- Blocking at nginx. The decision belongs next to the credential check, where we know
  whether an attempt failed.
- Detecting account takeover after a successful sign-in.

## Design

### Keying

Attempts are counted per client IP address. The app only ever talks to nginx, so the
client address comes from `X-Forwarded-For`, read by `clientIp()` in `src/client-ip.js`:

1. Start from the socket peer address. If it is not a trusted proxy, it is the client and
   the header is ignored.
2. Otherwise walk `X-Forwarded-For` from right to left, skipping trusted proxies. The
   first untrusted entry is the client.

Entries to the left of that one were written by the client and cannot be trusted. Trusted
proxies are listed in `loginThrottle.trustedProxies`.

### Counting

Every failed login (`401`) counts against the client address, whether or not the email
exists. Counting uses a sliding window: an attempt is blocked when the address already has
`maxFailures` failures within the last `windowSeconds`. A successful login does not clear
earlier failures, so an attacker cannot reset the count by signing in to an account they
own.

### Limits

| Setting | Value |
| --- | --- |
| `maxFailures` | 5 |
| `windowSeconds` | 900 (15 minutes) |
| `maxTrackedClients` | 50,000 |

When `maxTrackedClients` addresses are tracked, the address whose last failure is oldest
is dropped to make room.

### Response

A blocked attempt gets `429 {"error":"too_many_attempts"}` with `Retry-After` set to the
seconds until the oldest counted failure leaves the window. The password is not checked,
so a blocked attempt costs no scrypt call and reveals nothing about the password.

## Requirements

- R1. Blocked attempts are refused before the password is checked.
- R2. Responses do not reveal whether an email has an account.
- R3. Limits can be changed through configuration, without a code change.
- R4. Failure counts must never be lost. Every failure is written to
  `loginThrottle.stateFile` and flushed to disk (fsync) before the `401` is sent, so a
  crash or a deploy cannot reset an attacker's count.

## Open questions

- Per-account limit. Per-address counting does little against stuffing spread over
  thousands of addresses (see ACC-198). A per-account ceiling would catch that, but anyone
  who knows a customer's email could then lock that customer out on purpose. Security wants
  the ceiling; Support expects lockout tickets. Undecided, tracked in ACC-212.

## Rollout

1. Ship with `loginThrottle.enabled: true` in all regions.
2. Watch the `login_throttled` log line for a week.
3. Revisit the limits with real numbers.

## Testing

Unit tests for `clientIp()`, the throttle, and the file store. HTTP tests for the `429`
path.
