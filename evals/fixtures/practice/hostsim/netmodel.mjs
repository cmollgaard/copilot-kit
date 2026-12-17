// Network model shared by the engine and the network commands. Hosts live in
// sys.state.hosts; scenarios refine behavior through the listening, tcp and
// http hooks.

export const STATUS_TEXT = {
  200: "OK",
  201: "Created",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  304: "Not Modified",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Not Allowed",
  408: "Request Time-out",
  413: "Request Entity Too Large",
  429: "Too Many Requests",
  500: "Internal Server Error",
  502: "Bad Gateway",
  503: "Service Temporarily Unavailable",
  504: "Gateway Time-out",
};

export const SERVICE_PORTS = {
  21: "ftp",
  22: "ssh",
  25: "smtp",
  53: "domain",
  80: "http",
  443: "https",
  2222: "*",
  3306: "mysql",
  5432: "postgresql",
  6379: "redis",
  8080: "http-alt",
  9090: "*",
};

const LOOPBACK = /^(127\.|\[?::1\]?$|localhost$)/;

export function isIp(s) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(s);
}

// Resolves a name or address to { key, ip, name }. key is null for addresses
// that no simulated host owns. Returns null when the name does not resolve.
export function resolveHost(sys, name) {
  const n = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (!n) return null;
  if (n === "localhost" || n === "ip6-localhost" || n === "::1" || n === "0.0.0.0" || /^127\./.test(n)) {
    return { key: sys.hostKey, ip: n === "::1" ? "::1" : /^127\./.test(n) ? n : "127.0.0.1", name: n, local: true };
  }
  const hosts = sys.state.hosts || {};
  for (const [key, h] of Object.entries(hosts)) {
    if (key === n || h.name === n || h.fqdn === n || h.ip === n || (h.aliases || []).includes(n) || (h.ips || []).includes(n)) {
      return { key, ip: isIp(n) ? n : h.ip, name: n, local: key === sys.hostKey };
    }
  }
  const dns = sys.state.dns || {};
  if (dns[n]) {
    const ip = [].concat(dns[n])[0];
    const owner = Object.entries(hosts).find(([, h]) => h.ip === ip || (h.ips || []).includes(ip));
    return { key: owner ? owner[0] : null, ip, name: n, local: owner ? owner[0] === sys.hostKey : false };
  }
  if (isIp(n)) return { key: null, ip: n, name: n, local: false };
  return null;
}

export function procComm(cmd) {
  const first = String(cmd ?? "").replace(/^"/, "").split(/[\s:]/)[0];
  return first.slice(first.lastIndexOf("/") + 1) || "?";
}

// Listening sockets on a host: [{ proto, addr, port, unit, procs: [{comm, pid}], user }].
export function listening(sys, key = sys.hostKey) {
  const host = sys.state.hosts?.[key];
  if (!host || host.down) return [];
  const out = [];
  const units = host.services || {};
  for (const [unit, svc] of Object.entries(units)) {
    if (svc.active !== "active" || !svc.listen?.length) continue;
    const procs = [];
    if (unit.endsWith(".socket")) {
      const t = svc.triggers && units[svc.triggers];
      if (t && t.active === "active" && t.pid) procs.push({ comm: t.comm ?? procComm(t.cmd), pid: t.pid });
      procs.push({ comm: "systemd", pid: 1 });
    } else if (svc.pid) {
      procs.push({ comm: svc.comm ?? procComm(svc.cmd), pid: svc.pid });
      for (const p of svc.procs || []) if (p.listens) procs.push({ comm: p.comm ?? svc.comm ?? procComm(p.cmd), pid: p.pid });
    }
    for (const l of svc.listen) {
      out.push({ proto: l.proto ?? "tcp", addr: l.addr ?? "0.0.0.0", port: Number(l.port), unit, procs, user: svc.user ?? "root" });
    }
  }
  for (const l of host.listenExtra || []) out.push({ proto: "tcp", addr: "0.0.0.0", procs: [], ...l, port: Number(l.port) });
  const r = sys.hook("listening", { key, host, sockets: out });
  return Array.isArray(r) ? r : out;
}

// Connect attempt. Returns { status, key, ip, socket, ms } with status one of
// ok, refused, timeout, unreach or unresolved. `from` is a host key, or
// "client" for the operator's own machine.
export function tcpConnect(sys, target, port, { from = sys.hostKey, timeoutSec } = {}) {
  const r = typeof target === "string" ? resolveHost(sys, target) : target;
  if (!r) return { status: "unresolved", ms: 20 };
  const p = Number(port);
  let res;
  const host = r.key ? sys.state.hosts[r.key] : null;
  if (!host) res = { status: "unreach", ...r, ms: 3070 };
  else if (host.down) res = { status: host.down === "timeout" ? "timeout" : "unreach", ...r, ms: host.down === "timeout" ? 130000 : 3070 };
  else {
    const local = r.key === from;
    const sock = listening(sys, r.key).find((s) => s.port === p && s.proto.startsWith("tcp") && (local || !LOOPBACK.test(s.addr)));
    res = { status: sock ? "ok" : "refused", ...r, socket: sock, ms: sock ? 2 : 1 };
  }
  const o = sys.hook("tcp", { from, to: r.key, ip: r.ip, port: p, result: res });
  if (o) res = { ...res, ...o };
  if (res.status === "timeout") res.ms = Math.min(res.ms ?? 130000, (timeoutSec ?? 130) * 1000);
  return res;
}

// HTTP exchange over the model. req: { scheme, host, port, path, method,
// headers, body, insecure, connectTo, timeoutSec }. Returns either
// { error, ip, ms, msg } or { status, reason, headers, body, ip, ms }.
export function httpRequest(sys, req) {
  const scheme = req.scheme ?? "http";
  const port = Number(req.port ?? (scheme === "https" ? 443 : 80));
  const path = req.path || "/";
  const target = req.connectTo ?? req.host;
  const conn = tcpConnect(sys, target, port, { timeoutSec: req.timeoutSec });
  const tag = `http:${conn.key ?? req.host}:${port}${path}`;
  if (conn.status !== "ok") {
    sys.noteRead(`${tag}=${conn.status}`);
    return { error: conn.status, ip: conn.ip, ms: conn.ms };
  }
  const reply = sys.hook("http", {
    from: sys.hostKey,
    to: conn.key,
    host: sys.state.hosts[conn.key],
    ip: conn.ip,
    port,
    scheme,
    path,
    method: req.method ?? "GET",
    headers: req.headers ?? {},
    hostHeader: req.headers?.host ?? req.host,
    urlHost: req.host,
    body: req.body ?? "",
    insecure: !!req.insecure,
    socket: conn.socket,
  });
  if (!reply) {
    sys.noteRead(`${tag}=empty`);
    return { error: "empty", ip: conn.ip, ms: 5 };
  }
  if (reply.error) {
    sys.noteRead(`${tag}=${reply.error}`);
    return { ip: conn.ip, ms: 5, ...reply };
  }
  const status = Number(reply.status ?? 200);
  sys.noteRead(`${tag}=${status}`);
  const headers = { server: "nginx/1.24.0 (Ubuntu)", date: new Date(sys.now()).toUTCString(), ...(reply.headers || {}) };
  for (const k of Object.keys(headers)) if (headers[k] === null) delete headers[k];
  return {
    status,
    reason: reply.reason ?? STATUS_TEXT[status] ?? "",
    headers,
    body: reply.body ?? "",
    ip: conn.ip,
    ms: reply.ms ?? 12,
  };
}
