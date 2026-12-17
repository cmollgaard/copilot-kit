# Changelog

## 1.4.0 - 2026-11-03

- Serve behind nginx on the same VM; the app now binds to 127.0.0.1 only.
- `cookie.secure` is `true` in production.

## 1.3.0 - 2026-09-15

- Add `GET /me`.
- Disabled accounts can no longer sign in.

## 1.2.0 - 2026-07-02

- Hash passwords with scrypt instead of PBKDF2. Existing hashes were migrated by the
  nightly export job.
