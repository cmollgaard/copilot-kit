# Architecture

acme-accounts is a small Node.js HTTP service with no runtime dependencies. It signs
customers in to the Acme portal and answers "who is signed in" for the portal front end.

## Request path

    browser --HTTPS--> nginx (:443, same VM) --HTTP--> acme-accounts (127.0.0.1:8080)

- nginx terminates TLS and forwards every request to the app over loopback. The app binds
  to `127.0.0.1` only, so nginx is the only peer it ever sees.
- nginx sets `X-Forwarded-For` with `$proxy_add_x_forwarded_for`, which appends the
  address nginx received the request from to whatever header the client sent. It also
  sets `X-Forwarded-Proto`. See `deploy/nginx/accounts.conf`.
- One instance runs per region. Instances share nothing; customer records are copied into
  `data/users.json` by the nightly export job.

## Modules

| Module | Role |
| --- | --- |
| `src/main.js` | Loads config and users, starts the HTTP server, handles SIGTERM. |
| `src/app.js` | Request routing and the login, logout, and `/me` handlers. |
| `src/config.js` | Loads and merges configuration. |
| `src/users.js` | Customer lookup and scrypt password checks. |
| `src/sessions.js` | In-memory sessions with a fixed lifetime. |
| `src/http-util.js` | JSON bodies, JSON responses, and cookies. |

## Restarts

Deploys restart the process, about twice a week. Sessions live in memory, so a deploy
signs everyone out; the portal treats that like an expired session and shows the sign-in
page again.

## Performance budget

A password check is one scrypt call, about 50 ms of CPU. The service handles normal
traffic (around 3 logins per second at peak) on one core with plenty of headroom. Anything
on the login path that blocks the event loop delays every other request on the instance.
