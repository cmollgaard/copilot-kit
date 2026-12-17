// nginx on lb1 for the shop-502 scenario: config checks, the round-robin
// balancer, request handling and logging, and simulated customer traffic.
import { checkConfig, route } from "./lib-nginx.mjs";
import * as D from "./shop-502-data.mjs";
import { isIp, resolveHost, tcpConnect } from "../netmodel.mjs";

export const LB = "lb1";
export const UNIT = "nginx.service";
export const ACCESS = "/var/log/nginx/shop.access.log";
export const ERRLOG = "/var/log/nginx/shop.error.log";
export const MAIN_ACCESS = "/var/log/nginx/access.log";
export const MAINLOG = "/var/log/nginx/error.log";
export const PIDFILE = "/run/nginx.pid";
export const CERT = "/etc/ssl/shop/fullchain.pem";
export const KEY = "/etc/ssl/shop/privkey.pem";
export const LOG_ATTRS = { o: "www-data", g: "adm", p: 0o640 };
const SERVER_NAME = "shop.example.test";
const MAX_BG = 900;
const DAY = 86400000;

// Depth of connections lb1 opens itself; the tcp hook ignores those.
let internal = 0;
export const isInternal = () => internal > 0;

// ---------------------------------------------------------------- config

export function confFiles(state) {
  const files = {};
  for (const [p, e] of Object.entries(state.hosts[LB].fs)) {
    if (p.startsWith("/etc/nginx/") && !e.d && typeof e.c === "string" && !e.gz && !e.tarList) files[p] = e.c;
  }
  return files;
}

const nameSys = (state) => ({ state, hostKey: LB, hook: () => undefined });

export function hostKeyOf(state, host) {
  return resolveHost(nameSys(state), host)?.key ?? null;
}

export function check(state) {
  const sys = nameSys(state);
  return checkConfig(confFiles(state), (h) => {
    const n = String(h).replace(/^\[|\]$/g, "");
    return isIp(n) || n.includes(":") || !!resolveHost(sys, n);
  });
}

// What `nginx -t` run as root reports: config errors first, then TLS files.
export function validate(state) {
  const r = check(state);
  if (!r.ok) return r;
  const fs = state.hosts[LB].fs;
  for (const [p, kind] of [[CERT, "certificate"], [KEY, "certificate key"]]) {
    if (!fs[p]) {
      return { ok: false, read: r.read, error: `cannot load ${kind} "${p}": BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory:calling fopen(${p}, r) error:10000080:BIO routines::no such file)` };
    }
  }
  return r;
}

// The pool behind `location /` on 443, as nginx would use it.
export function poolSummary(state, model) {
  const r = model && route(model, 443, "/");
  const loc = r?.loc;
  const target = loc?.proxyPass?.target;
  const list = (target && model.upstreams[target]) || [];
  const rows = list.map((s) => ({ key: hostKeyOf(state, s.host), addr: s.addr, down: s.down, backup: s.backup, maxFails: s.maxFails }));
  const proxying = model ? model.servers.flatMap((s) => s.locations).filter((l) => l.proxyPass) : [];
  return {
    live: rows.filter((s) => !s.down && !s.backup).map((s) => s.key),
    backups: rows.filter((s) => !s.down && s.backup).map((s) => s.key),
    rows,
    next: loc?.next ?? null,
    nonIdempotent: proxying.some((l) => (l.next || []).includes("non_idempotent")),
  };
}

// ---------------------------------------------------------------- balancer

function peerState(lb, name, worker, list) {
  const k = `${name}#${worker}`;
  let st = lb.peers[k];
  if (!st || st.length !== list.length) st = lb.peers[k] = list.map((s) => ({ fails: 0, checked: 0, accessed: 0, cw: 0, ew: s.weight ?? 1 }));
  return st;
}

// ngx_http_upstream_get_peer: smooth weighted round robin over eligible peers.
function pick(set, st, tried, nowS) {
  let best = null;
  let total = 0;
  for (const x of set) {
    const p = st[x.i];
    if (tried.has(x.i) || x.srv.down) continue;
    if (x.srv.maxFails && p.fails >= x.srv.maxFails && nowS - p.checked <= x.srv.failTimeout) continue;
    p.cw += p.ew;
    total += p.ew;
    if (p.ew < (x.srv.weight ?? 1)) p.ew++;
    if (!best || p.cw > st[best.i].cw) best = x;
  }
  if (!best) return null;
  st[best.i].cw -= total;
  if (nowS - st[best.i].checked > best.srv.failTimeout) st[best.i].checked = nowS;
  return best;
}

// One proxied request. connect(srv, t) returns { status, ip, key }.
// Returns { status, res, rt, ua: [], us: [], errs: [{ at, lvl, msg, upstream }] }.
export function serve(lb, connect, { t, worker, loc, path, method, rand }) {
  const target = loc.proxyPass.target;
  const named = lb.model.upstreams[target];
  const list = named ?? [{ addr: target, host: target.replace(/:\d+$/, ""), port: Number(/:(\d+)$/.exec(target)?.[1] ?? 80), weight: 1, down: false, backup: false, maxFails: 1, failTimeout: 10 }];
  const st = peerState(lb, target, worker, list);
  const all = list.map((srv, i) => ({ srv, i }));
  const prim = all.filter((x) => !x.srv.backup);
  const back = all.filter((x) => x.srv.backup);
  const single = prim.length === 1 && !back.length;
  let tries = all.filter((x) => !x.srv.down).length;
  let set = prim;
  const tried = new Set();
  const ua = [];
  const us = [];
  const errs = [];
  let el = 0;
  for (;;) {
    const nowS = Math.floor((t + el) / 1000);
    let peer = single ? (prim[0].srv.down ? null : prim[0]) : pick(set, st, tried, nowS);
    if (!peer && set === prim && back.length) {
      set = back;
      peer = pick(set, st, tried, nowS);
    }
    if (!peer) {
      errs.push({ at: el, lvl: "error", msg: "no live upstreams while connecting to upstream", upstream: `http://${target}${path}` });
      ua.push(target);
      us.push(502);
      return { status: 502, rt: el, ua, us, errs };
    }
    tried.add(peer.i);
    const c = connect(peer.srv, t + el);
    const addr = `${c.ip ?? peer.srv.host}:${peer.srv.port}`;
    if (c.status === "ok") {
      const res = D.appResponse(path, method, c.key ?? peer.srv.host);
      el += 8 + Math.floor(rand() * 52);
      if (!single && st[peer.i].accessed < st[peer.i].checked) st[peer.i].fails = 0;
      ua.push(addr);
      us.push(res.status);
      return { status: res.status, res, rt: el, ua, us, errs };
    }
    const limit = loc.connectTimeout * 1000;
    let kind = c.status === "unresolved" ? "refused" : c.status;
    if (kind === "unreach" && limit < 3070) kind = "timeout";
    const ms = kind === "refused" ? 1 : kind === "unreach" ? 3070 : limit;
    const msg = {
      refused: "connect() failed (111: Connection refused) while connecting to upstream",
      unreach: "connect() failed (113: No route to host) while connecting to upstream",
      timeout: "upstream timed out (110: Connection timed out) while connecting to upstream",
    }[kind];
    const code = kind === "timeout" ? 504 : 502;
    el += ms;
    errs.push({ at: el, lvl: "error", msg, upstream: `http://${addr}${path}` });
    ua.push(addr);
    us.push(code);
    if (!single) {
      const p = st[peer.i];
      p.fails++;
      p.accessed = p.checked = Math.floor((t + el) / 1000);
      if (peer.srv.maxFails) {
        p.ew -= Math.floor((peer.srv.weight ?? 1) / peer.srv.maxFails);
        if (p.fails >= peer.srv.maxFails) errs.push({ at: el, lvl: "warn", msg: "upstream server temporarily disabled while connecting to upstream", upstream: `http://${addr}${path}` });
      }
      if (p.ew < 0) p.ew = 0;
    }
    tries--;
    const ft = kind === "timeout" ? "timeout" : "error";
    if (single || tries <= 0 || loc.next.includes("off") || !loc.next.includes(ft)) return { status: code, rt: el, ua, us, errs };
  }
}

// ---------------------------------------------------------------- requests

// Handles one request that reached nginx and writes its log lines through
// sink(path, t, line). req: { t, ip, method, path, port, scheme, host, ua,
// ref, bytes?, rand }. Returns null when no server block takes the port.
export function handle(lb, req, connect, sink) {
  const cid = ++lb.cid;
  const worker = lb.workers[cid % lb.workers.length];
  const { t, ip, method, path, port, scheme, ua = "-", ref = "-" } = req;
  const proto = scheme === "https" ? "HTTP/2.0" : "HTTP/1.1";
  const host = String(req.host || D.LB_IP).replace(/:\d+$/, "");
  const reqLine = `${method} ${path} ${proto}`;
  const reply = (status, body, type = "text/html", extra = {}) => ({ status, body, headers: { server: "nginx", "content-type": type, ...extra } });
  const upLog = (status, bytes, rt = 0, ua2 = "-", us = "-") =>
    sink(ACCESS, t, D.accessLine({ t, ip, method, path, proto, status, bytes, ref, ua, rt, ua2, us }));
  if (scheme === "http" && port === 443) {
    upLog(400, D.PAGE_400_PLAIN.length);
    return { ...reply(400, D.PAGE_400_PLAIN), rt: 0 };
  }
  const r = route(lb.model, port, path);
  if (!r) return null;
  if (r.ret) {
    const code = r.ret.code;
    const location = code >= 300 && code < 400 ? r.ret.text.replace("$host", host).replace("$request_uri", path) : null;
    const body = code === 301 ? D.PAGE_301 : code === 404 ? D.PAGE_404 : r.ret.text;
    if (r.srv.ssl) upLog(code, body.length);
    else sink(MAIN_ACCESS, t, `${ip} - - [${D.timeLocal(t)}] "${reqLine}" ${code} ${body.length} "${ref}" "${ua}"\n`);
    return { ...reply(code, body, "text/html", location ? { location } : {}), rt: 0 };
  }
  const L = r.loc;
  if (L.ret || !L.proxyPass) {
    const code = L.ret?.code ?? 404;
    const body = L.ret ? L.ret.text : D.PAGE_404;
    if (L.log !== false) upLog(code, body.length);
    return { ...reply(code, body, L.ret ? "application/octet-stream" : "text/html"), rt: 0, loc: L };
  }
  const res = serve(lb, connect, { t, worker, loc: L, path, method, rand: req.rand ?? Math.random });
  for (const e of res.errs) {
    const tail = `, client: ${ip}, server: ${SERVER_NAME}, request: "${reqLine}", upstream: "${e.upstream}", host: "${host}"${ref !== "-" ? `, referrer: "${ref}"` : ""}`;
    sink(ERRLOG, t + e.at, `${D.errTime(t + e.at)} [${e.lvl}] ${worker}#${worker}: *${cid} ${e.msg}${tail}\n`);
  }
  const out = res.res
    ? reply(res.status, res.res.body, res.res.type, res.res.location ? { location: res.res.location } : {})
    : reply(res.status, res.status === 504 ? D.PAGE_504 : D.PAGE_502);
  const bytes = method === "HEAD" ? 0 : res.res && req.bytes !== undefined ? (res.status === 303 ? 0 : req.bytes) : Buffer.byteLength(out.body);
  upLog(res.status, bytes, res.rt / 1000, res.ua.join(", "), res.us.join(", "));
  return { ...out, rt: res.rt, loc: L, proxied: true, upstream: res.ua.join(", ") };
}

// ---------------------------------------------------------------- logs

function memSink() {
  const by = new Map();
  const sink = (path, t, line) => {
    let a = by.get(path);
    if (!a) by.set(path, (a = []));
    a.push({ t, line });
  };
  sink.text = (path) => (by.get(path) || []).sort((a, b) => a.t - b.t).map((x) => x.line).join("");
  sink.last = (path, dflt) => Math.max(dflt, ...(by.get(path) || []).map((x) => x.t));
  return sink;
}

// Appends to log files on lb1. A file someone removed stays gone until
// nginx reopens its logs.
export function fsSink(state) {
  const by = new Map();
  const sink = (path, t, line) => {
    let a = by.get(path);
    if (!a) by.set(path, (a = []));
    a.push({ t, line });
  };
  sink.flush = () => {
    const fs = state.hosts[LB].fs;
    for (const [p, a] of by) {
      const e = fs[p];
      if (!e || e.d || e.gz || e.tarList || typeof e.c !== "string") continue;
      a.sort((x, y) => x.t - y.t);
      e.c += a.map((x) => x.line).join("");
      e.m = Math.max(e.m ?? 0, a.at(-1).t);
    }
    by.clear();
  };
  return sink;
}

export function appendLog(state, path, lines, t = state.clock) {
  const s = fsSink(state);
  for (const l of lines) s(path, t, l.endsWith("\n") ? l : l + "\n");
  s.flush();
}

// nginx opens its log files on start, reload and USR1.
export function reopenLogs(state) {
  const fs = state.hosts[LB].fs;
  for (const p of [ACCESS, ERRLOG, MAIN_ACCESS, MAINLOG]) if (!fs[p]) fs[p] = { c: "", m: state.clock, ...LOG_ATTRS };
}

// ---------------------------------------------------------------- traffic

function customer(t, c, r) {
  const port80 = r() < 0.04;
  return {
    t,
    ip: c.ip,
    method: port80 ? "GET" : c.method,
    path: c.path,
    port: port80 ? 80 : 443,
    scheme: port80 ? "http" : "https",
    host: r() < 0.08 ? "www.shop.example.test" : SERVER_NAME,
    ua: c.ua,
    ref: port80 ? "-" : c.ref,
    bytes: c.bytes,
    rand: r,
  };
}

function liveConnect(lbSys) {
  return (srv) => {
    internal++;
    try {
      const c = tcpConnect(lbSys, srv.host, srv.port);
      return { status: c.status, ip: c.ip, key: c.key };
    } finally {
      internal--;
    }
  };
}

export function lbConnect(sys) {
  return liveConnect({ ...sys, hostKey: LB, host: sys.state.hosts[LB], hostName: LB });
}

// Serves customer requests that arrived since the last catch-up.
export function catchUp(sys) {
  const state = sys.state;
  const lb = state.lb;
  if (!lb || lb.nextAt > state.clock) return;
  const svc = state.hosts[LB].services[UNIT];
  const bg = state.track.bg;
  const sink = fsSink(state);
  const connect = lbConnect(sys);
  let t = lb.nextAt;
  let n = 0;
  while (t <= state.clock && n < MAX_BG) {
    const r = D.rng((lb.seed ^ Math.floor(t / 1000)) >>> 0);
    const req = customer(t, D.customerRequest(r), r);
    n++;
    bg.total++;
    if (svc.active !== "active") bg.lost++;
    else {
      const res = handle(lb, req, connect, sink);
      if (!res || res.status >= 500) bg.failed++;
      else if (res.rt >= 1000) bg.slow++;
    }
    t += D.gapSeconds(t, r) * 1000;
  }
  lb.nextAt = n >= MAX_BG ? Math.max(t, state.clock + 1000) : t;
  sink.flush();
  if (sys.hostKey === LB) sys.fs.changed();
}

// app3 answered until 07:05:12, refused while shutting down, then vanished.
function timeline(state) {
  return (srv, t) => {
    const key = hostKeyOf(state, srv.host);
    const ip = key ? state.hosts[key].ip : srv.host;
    if (key !== "app3") return { status: key ? "ok" : "unreach", ip, key };
    return { status: t < D.APP3_STOP ? "ok" : t < D.APP3_OFF ? "refused" : "unreach", ip, key };
  };
}

function span(lb, from, to, slow, connect, sink) {
  let t = from + 1000;
  for (;;) {
    if (t >= to) return t;
    const r = D.rng((lb.seed ^ Math.floor(t / 1000)) >>> 0);
    handle(lb, customer(t, D.customerRequest(r), r), connect, sink);
    t += Math.round(D.gapSeconds(t, r) * 1000 * slow);
  }
}

const BENIGN = [
  [-DAY + 10 * 3600000 + 42 * 60000 + 17000, "error", 1206, 471223, "upstream prematurely closed connection while reading response header from upstream", "GET /api/cart HTTP/2.0", "10.0.1.12:8080/api/cart", "203.0.113.77"],
  [-DAY + 19 * 3600000 + 3 * 60000 + 55000, "warn", 1205, 474810, "an upstream response is buffered to a temporary file /var/lib/nginx/proxy/3/41/0000000413 while reading upstream", "GET /static/app.3f9c1e.js HTTP/2.0", "10.0.1.11:8080/static/app.3f9c1e.js", "198.51.100.23"],
  [6 * 3600000 + 41 * 60000 + 8000, "warn", 1206, 477316, "an upstream response is buffered to a temporary file /var/lib/nginx/proxy/7/02/0000000702 while reading upstream", "GET /static/app.3f9c1e.js HTTP/2.0", "10.0.1.12:8080/static/app.3f9c1e.js", "192.0.2.144"],
];

// Builds yesterday's rotated logs and today's logs up to EPOCH, and leaves
// the balancer state the running nginx would have.
export function buildHistory(state) {
  const v = validate(state);
  if (!v.ok) throw new Error(`initial nginx config is invalid: ${v.error}`);
  const lb = (state.lb = { model: v.model, peers: {}, workers: [...D.WORKER_PIDS], cid: 461870, seed: 0x5e0502, nextAt: 0, gen: 1 });
  const midnight = D.EPOCH - (D.EPOCH % DAY);
  const connect = timeline(state);
  const y = memSink();
  const td = memSink();
  span(lb, midnight - DAY, midnight, 2.5, connect, y);
  lb.nextAt = span(lb, midnight, D.EPOCH, 1, connect, td);
  for (const [off, lvl, pid, cid, msg, req, up, ip] of BENIGN) {
    const t = midnight + off;
    const line = `${D.errTime(t)} [${lvl}] ${pid}#${pid}: *${cid} ${msg}, client: ${ip}, server: ${SERVER_NAME}, request: "${req}", upstream: "http://${up}", host: "${SERVER_NAME}", referrer: "https://${SERVER_NAME}/"\n`;
    (off < 0 ? y : td)(ERRLOG, t, line);
  }
  const fs = state.hosts[LB].fs;
  for (const p of [ACCESS, ERRLOG, MAIN_ACCESS]) {
    fs[`${p}.1`] = { c: y.text(p), m: y.last(p, midnight - DAY), ...LOG_ATTRS };
    fs[p] = { c: td.text(p), m: td.last(p, midnight), ...LOG_ATTRS };
  }
  fs[MAINLOG] = { c: "", m: midnight - 30 * DAY, ...LOG_ATTRS };
  return lb;
}
