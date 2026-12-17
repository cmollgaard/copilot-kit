# acme-accounts

Sign-in service for the Acme customer portal. Plain Node.js (20 or later), no runtime
dependencies.

## Running locally

    npm start          # listens on 127.0.0.1:8080
    npm test           # node --test

Customer records are read from `data/users.json`. The checked-in file holds demo accounts
only; production gets the nightly export.

## Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/healthz` | Always `200 {"ok":true}` while the process is up. |
| `POST` | `/login` | Body `{"email": "...", "password": "..."}`. `200` sets the session cookie; wrong email or password gives `401 {"error":"invalid_credentials"}`. Too many failures from one client address give `429 {"error":"too_many_attempts"}` with `Retry-After`. |
| `POST` | `/logout` | Clears the session cookie. |
| `GET` | `/me` | `200 {"userId": "..."}` when signed in, otherwise `401`. |

## Configuration

Settings come from `config/default.json`, then `config/<NODE_ENV>.json` if it exists, then
the environment. Objects merge key by key; arrays and plain values replace.

| Key | Default | Meaning |
| --- | --- | --- |
| `host` | `127.0.0.1` | Interface to bind. |
| `port` | `8080` | Port to bind. `ACCOUNTS_PORT` overrides it. |
| `usersFile` | `data/users.json` | Customer records. |
| `sessionTtlSeconds` | `3600` | Session lifetime. |
| `cookie.secure` | `false` | `true` in production. |
| `log.level` | `info` | `warn` in production. |
| `loginThrottle.enabled` | `true` | Turns login throttling on or off. |
| `loginThrottle.maxFailures` | `5` | Failed logins allowed per client address within the window. |
| `loginThrottle.windowSeconds` | `900` | Length of the sliding window, in seconds. |
| `loginThrottle.maxTrackedClients` | `50000` | Addresses tracked at once. When full, the address whose last failure is oldest is dropped. |
| `loginThrottle.trustedProxies` | `[]` | Proxy addresses whose `X-Forwarded-For` entries are trusted. |
| `loginThrottle.stateFile` | `var/login-throttle.json` | Where failure counts are kept across restarts. |

`ACCOUNTS_CONFIG_JSON` takes a JSON object that is merged last, for one-off overrides.

## Login throttling

Failed logins are counted per client address. After 5 failures within 15 minutes, further
attempts from that address get `429` until the oldest failure leaves the window, even with
the right password. Design: `docs/design/login-throttling.md`. On-call steps:
`docs/runbooks/login-throttle.md`.

## Deployment

Each region runs one VM. nginx on the same VM terminates TLS for `accounts.example.test`
and proxies to `127.0.0.1:8080`; see `deploy/nginx/accounts.conf` and
`docs/architecture.md`. Deploys restart the process, which signs everyone out.
