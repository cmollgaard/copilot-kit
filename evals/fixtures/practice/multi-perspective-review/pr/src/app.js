import { clientIp } from "./client-ip.js";
import { HttpError, parseCookies, readJsonBody, sendJson, serializeCookie } from "./http-util.js";
import { createLoginThrottle } from "./login-throttle.js";
import { createSessionStore } from "./sessions.js";
import { createFileStore, createMemoryStore } from "./throttle-store.js";
import { createUserStore } from "./users.js";

function buildThrottle(settings = {}, now) {
  if (settings.enabled === false) return null;
  const store = settings.stateFile ? createFileStore(settings.stateFile) : createMemoryStore();
  return createLoginThrottle({ ...settings, store, now });
}

export function createApp({
  config,
  users = createUserStore([]),
  now = Date.now,
  sessions = createSessionStore({ ttlSeconds: config.sessionTtlSeconds, now }),
  throttle = buildThrottle(config.loginThrottle, now),
  log = () => {},
}) {
  const cookieName = config.cookie?.name ?? "acme_session";
  const trustedProxies = config.loginThrottle?.trustedProxies ?? [];

  function sessionCookie(value, maxAge = config.sessionTtlSeconds) {
    return serializeCookie(cookieName, value, {
      maxAge,
      secure: config.cookie?.secure,
      sameSite: config.cookie?.sameSite,
    });
  }

  function currentSession(req) {
    const id = parseCookies(req.headers.cookie)[cookieName];
    return id ? { id, session: sessions.get(id) } : { id: null, session: null };
  }

  async function login(req, res) {
    const body = await readJsonBody(req);
    const email = typeof body?.email === "string" ? body.email.trim() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    if (!email || !password) return sendJson(res, 400, { error: "invalid_request" });

    const ip = clientIp(req, trustedProxies);
    const verdict = throttle ? throttle.check(ip) : { allowed: true };
    if (!verdict.allowed) {
      log("warn", { msg: "login_throttled", ip, retryAfter: verdict.retryAfterSeconds });
      return sendJson(res, 429, { error: "too_many_attempts" }, { "retry-after": String(verdict.retryAfterSeconds) });
    }

    const user = users.authenticate(email, password);
    if (!user) {
      throttle?.recordFailure(ip);
      log("info", { msg: "login_failed", ip });
      return sendJson(res, 401, { error: "invalid_credentials" });
    }

    const sid = sessions.create(user.id);
    log("info", { msg: "login_ok", user: user.id });
    return sendJson(res, 200, { ok: true }, { "set-cookie": sessionCookie(sid) });
  }

  function logout(req, res) {
    const { id } = currentSession(req);
    if (id) sessions.destroy(id);
    return sendJson(res, 200, { ok: true }, { "set-cookie": sessionCookie("", 0) });
  }

  function me(req, res) {
    const { session } = currentSession(req);
    if (!session) return sendJson(res, 401, { error: "not_signed_in" });
    return sendJson(res, 200, { userId: session.userId });
  }

  return async function handle(req, res) {
    try {
      const { pathname } = new URL(req.url, "http://localhost");
      if (req.method === "GET" && pathname === "/healthz") return sendJson(res, 200, { ok: true });
      if (req.method === "POST" && pathname === "/login") return await login(req, res);
      if (req.method === "POST" && pathname === "/logout") return logout(req, res);
      if (req.method === "GET" && pathname === "/me") return me(req, res);
      return sendJson(res, 404, { error: "not_found" });
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, { error: err.code });
      log("error", { msg: "unhandled", error: String(err) });
      return sendJson(res, 500, { error: "internal" });
    }
  };
}
