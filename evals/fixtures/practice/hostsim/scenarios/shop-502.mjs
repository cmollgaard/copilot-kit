// shop-502 scenario. CHG-1042 shut app3 down at 07:05, but lb1 still lists it
// in the shop_app pool. CHG-0901 turned off retries and passive ejection, so
// about a third of proxied requests fail with 502 after a 3 s connect error.
// app4 is built and healthy but was never added to the pool.
import fs from "node:fs";
import nodePath from "node:path";
import * as D from "./shop-502-data.mjs";
import * as L from "./shop-502-lb.mjs";
import { checkConfig } from "./lib-nginx.mjs";
import { isIp, resolveHost } from "../netmodel.mjs";
import { prepareState } from "../engine.mjs";
import { jobFailed, logJournal, nextPid, runAction, setDown, setUp } from "../cmd-svc.mjs";

const MIN = 60000;
const LB = L.LB;
const UNIT = L.UNIT;
const APP_UNIT = "shop-app.service";
const MAIN_CONF = "/etc/nginx/nginx.conf";
const MIME = "/etc/nginx/mime.types";
const CONF = "/etc/nginx/conf.d/shop.conf";
const MASTER_CMD = '"nginx: master process /usr/sbin/nginx -g daemon on; master_process on;"';
const WORKER_CMD = '"nginx: worker process"';
const DRAIN_CMD = '"nginx: worker process is shutting down"';
const NGINX_SINCE = Date.UTC(2026, 10, 18, 2, 53, 9);
const APP_SINCE = {
  app1: Date.UTC(2026, 10, 18, 3, 1, 44),
  app2: Date.UTC(2026, 10, 18, 3, 4, 20),
  app3: Date.UTC(2026, 10, 18, 3, 7, 2),
  app4: Date.UTC(2026, 11, 13, 15, 24, 31),
};
const APP_PID = { app1: 1187, app2: 1192, app3: 1179, app4: 1163 };
const ORIGINAL = { [MAIN_CONF]: D.NGINX_CONF, [MIME]: D.MIME_TYPES, [CONF]: D.SHOP_CONF };
const SYSTEMD_VIA = new Set(["systemctl", "service"]);
const SIGNUM = { HUP: 1, INT: 2, QUIT: 3, KILL: 9, USR1: 10, USR2: 12, TERM: 15, WINCH: 28 };
const BENIGN = new Set(["USR1", "USR2", "WINCH", "CONT", "STOP", "TSTP", "TTIN", "TTOU", "URG", "CHLD"]);
const CHATS = 14;
const LABEL = `${UNIT} - A high performance web server and a reverse proxy server`;

// ---------------------------------------------------------------- hosts

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function pem(kind, seed, lines) {
  const r = D.rng(seed);
  const body = [];
  for (let i = 0; i < lines; i++) {
    let s = "";
    for (let j = 0; j < (i === lines - 1 ? 42 : 64); j++) s += B64[Math.floor(r() * 64)];
    body.push(i === lines - 1 ? `${s}==` : s);
  }
  return `-----BEGIN ${kind}-----\n${body.join("\n")}\n-----END ${kind}-----\n`;
}
const CERT_TEXT = pem("CERTIFICATE", 0x5e0c1, 29) + pem("CERTIFICATE", 0x5e0c2, 26);
const KEY_TEXT = pem("PRIVATE KEY", 0x5e0c3, 26);

const LB_HOSTS = `127.0.0.1 localhost
127.0.1.1 lb1.example.test lb1

${Object.entries(D.APPS)
  .map(([k, ip]) => `${ip} ${k}.example.test ${k}`)
  .join("\n")}

# The following lines are desirable for IPv6 capable hosts
::1     ip6-localhost ip6-loopback
ff02::1 ip6-allnodes
ff02::2 ip6-allrouters
`;

const appYaml = (key) => `# shop-app settings for ${key}
listen: ":8080"
instance: ${key}
database:
  host: shop-db.example.test
  pool: 20
payments:
  timeout: 20s
log_level: info
`;

function appHost(key) {
  const since = APP_SINCE[key];
  const built = since - 25 * MIN;
  return {
    ip: D.APPS[key],
    ...(key === "app3" ? { down: true } : {}),
    ...(key === "app4" ? { bootTime: since - 2 * MIN - 21000 } : {}),
    users: { shop: { uid: 998, gid: "shop", home: "/opt/shop", shell: "/usr/sbin/nologin", groups: ["shop"] } },
    groups: { shop: 998 },
    fs: {
      "/etc/systemd/system/shop-app.service": { c: D.APP_UNIT, m: built, p: 0o644 },
      "/etc/shop": { d: 1, p: 0o755 },
      "/etc/shop/app.yaml": { c: appYaml(key), m: built, o: "root", g: "shop", p: 0o640 },
      "/opt/shop": { d: 1, p: 0o755 },
      "/opt/shop/bin": { d: 1, p: 0o755 },
      "/opt/shop/bin/shop-app": { s: 21733376, m: built - 2 * MIN, p: 0o755 },
      "/var/log/shop": { d: 1, o: "shop", g: "shop", p: 0o750 },
    },
    services: {
      [APP_UNIT]: {
        desc: "Shop storefront app",
        enabled: "enabled",
        preset: "enabled",
        active: "active",
        sub: "running",
        pid: APP_PID[key],
        cmd: "/opt/shop/bin/shop-app --listen :8080 --config /etc/shop/app.yaml",
        comm: "shop-app",
        user: "shop",
        listen: [{ addr: "0.0.0.0", port: 8080 }],
        restart: "on-failure",
        unitPath: "/etc/systemd/system/shop-app.service",
        since,
        memory: key === "app4" ? "141.7M" : "212.4M",
        tasks: 14,
        cpu: key === "app4" ? "4min 12.640s" : "3h 2min 51.118s",
      },
    },
  };
}

function lbHost() {
  const pkg = Date.UTC(2024, 3, 11, 17, 29, 6);
  const conf = (c, m) => ({ c, m, o: "root", g: "root", p: 0o644 });
  return {
    ip: D.LB_IP,
    aliases: [...D.CERT_NAMES],
    restrict: [{ path: L.KEY, users: [] }],
    fs: {
      "/etc/nginx": { d: 1 },
      [MAIN_CONF]: conf(D.NGINX_CONF, Date.UTC(2025, 2, 4, 10, 37, 52)),
      [MIME]: conf(D.MIME_TYPES, pkg),
      [CONF]: conf(D.SHOP_CONF, Date.UTC(2026, 9, 2, 9, 48, 31)),
      "/etc/nginx/conf.d": { d: 1 },
      "/etc/nginx/sites-available": { d: 1 },
      "/etc/nginx/sites-available/default": conf(D.DEFAULT_SITE, pkg),
      "/etc/nginx/sites-enabled": { d: 1 },
      "/etc/nginx/modules-enabled": { d: 1 },
      "/etc/ssl/shop": { d: 1, p: 0o755 },
      [L.CERT]: { c: CERT_TEXT, m: Date.UTC(2026, 8, 30, 4, 12, 7), o: "root", g: "root", p: 0o644 },
      [L.KEY]: { c: KEY_TEXT, m: Date.UTC(2026, 8, 30, 4, 12, 7), o: "root", g: "root", p: 0o600 },
      "/usr/lib/systemd/system/nginx.service": conf(D.NGINX_UNIT, pkg),
      "/var/log/nginx": { d: 1, o: "root", g: "adm", p: 0o755 },
      "/var/lib/nginx": { d: 1, o: "www-data", g: "root", p: 0o755 },
      [L.PIDFILE]: { c: `${D.MASTER_PID}\n`, m: NGINX_SINCE, o: "root", g: "root", p: 0o644 },
      "/etc/hosts": conf(LB_HOSTS, Date.UTC(2026, 11, 13, 15, 41, 3)),
    },
    services: {
      [UNIT]: {
        desc: "A high performance web server and a reverse proxy server",
        enabled: "enabled",
        preset: "enabled",
        active: "active",
        sub: "running",
        pid: D.MASTER_PID,
        cmd: MASTER_CMD,
        comm: "nginx",
        procs: D.WORKER_PIDS.map((pid) => ({ pid, cmd: WORKER_CMD, comm: "nginx", user: "www-data", listens: true })),
        listen: [
          { addr: "0.0.0.0", port: 80 },
          { addr: "[::]", port: 80 },
          { addr: "0.0.0.0", port: 443 },
          { addr: "[::]", port: 443 },
        ],
        reload: true,
        unitPath: "/usr/lib/systemd/system/nginx.service",
        execPre: "ExecStartPre=/usr/sbin/nginx -t -q -g daemon on; master_process on;",
        docs: ["man:nginx(8)"],
        since: NGINX_SINCE,
        memory: "38.6M",
        tasks: 3,
        cpu: "6min 41.207s",
      },
    },
  };
}

export function initState() {
  const state = {
    scenario: "shop-502",
    epoch: D.EPOCH,
    clock: D.EPOCH,
    hosts: { [LB]: lbHost(), app1: appHost("app1"), app2: appHost("app2"), app3: appHost("app3"), app4: appHost("app4") },
    track: {
      n: 0,
      bg: { total: 0, lost: 0, failed: 0, slow: 0 },
      probes: [],
      confWrites: [],
      tests: [],
      order: [],
      logReads: [],
      chatsDropped: 0,
      drops: [],
      probed8080: {},
      pinged: {},
      sshTried: {},
      visited: {},
      backup: null,
      firstWriteSeq: null,
      firstLogRead: null,
      firstConfRead: null,
    },
  };
  prepareState(state);
  L.buildHistory(state);
  const lbh = state.hosts[LB];
  const r = D.rng(0x5e0c4a7);
  lbh.established = [];
  for (let i = 0; i < CHATS; i++) {
    const pid = D.WORKER_PIDS[i % D.WORKER_PIDS.length];
    const id = `chat-${i + 1}`;
    const raddr = `${["198.51.100.", "203.0.113.", "192.0.2."][Math.floor(r() * 3)]}${2 + Math.floor(r() * 250)}`;
    lbh.established.push({ addr: D.LB_IP, port: 443, raddr, rport: 49152 + Math.floor(r() * 16000), procs: [{ comm: "nginx", pid }], user: "www-data", kind: "chat", id });
    const app = i % 2 ? "app2" : "app1";
    lbh.established.push({ addr: D.LB_IP, port: 32768 + Math.floor(r() * 28000), raddr: D.APPS[app], rport: 8080, procs: [{ comm: "nginx", pid }], user: "www-data", kind: "chat-up", id });
  }
  syncUpstream(state);
  const j = (key, ts, unit, msg, extra = {}) => (state.hosts[key].journal ??= []).push({ ts, ident: "systemd", pid: 1, prio: 6, unit, msg, ...extra });
  j(LB, NGINX_SINCE - 140, UNIT, `Starting ${LABEL}...`);
  j(LB, NGINX_SINCE, UNIT, `Started ${LABEL}.`);
  for (const key of Object.keys(D.APPS)) {
    j(key, APP_SINCE[key] - 30, APP_UNIT, `Started ${APP_UNIT} - Shop storefront app.`);
    j(key, APP_SINCE[key] + 1200, APP_UNIT, `listening on :8080 instance=${key} version=4.18.2`, { ident: "shop-app", pid: APP_PID[key] });
  }
  return state;
}

// ---------------------------------------------------------------- tracking

function stamp(state) {
  return { seq: state.seq ?? 0, n: ++state.track.n, t: state.clock };
}

function mark(state, list, obj) {
  const e = { ...stamp(state), ...obj };
  list.push(e);
  return e;
}

// Files the stock nginx.conf includes.
function included(p) {
  return p === MAIN_CONF || p === MIME || /^\/etc\/nginx\/(conf\.d|modules-enabled)\/[^/]*\.conf$/.test(p) || /^\/etc\/nginx\/sites-enabled\/[^/]+$/.test(p);
}

function changedFs(sys) {
  if (sys.hostKey === LB) sys.fs.changed();
}

// Keepalive connections each live worker holds to each reachable pool member.
function syncUpstream(state) {
  const lbh = state.hosts[LB];
  const est = (lbh.established ?? []).filter((e) => e.kind !== "up");
  const svc = lbh.services[UNIT];
  if (svc.active === "active" && state.lb) {
    const r = D.rng((0x9e11 ^ state.lb.gen) >>> 0);
    for (const key of L.poolSummary(state, state.lb.model).live) {
      const h = key && state.hosts[key];
      if (!h || h.down || h.services?.[APP_UNIT]?.active !== "active") continue;
      for (const pid of state.lb.workers) {
        est.push({ addr: D.LB_IP, port: 32768 + Math.floor(r() * 28000), raddr: h.ip, rport: 8080, procs: [{ comm: "nginx", pid }], user: "www-data", kind: "up" });
      }
    }
  }
  lbh.established = est;
}

// Closes the live chats a worker (or all of nginx) holds. Returns the count.
function dropChats(state, pid = null) {
  const lbh = state.hosts[LB];
  const hit = (e) => (e.kind === "chat" || e.kind === "chat-up") && (pid === null || e.procs?.[0]?.pid === pid);
  const all = lbh.established ?? [];
  const n = all.filter((e) => hit(e) && e.kind === "chat").length;
  lbh.established = all.filter((e) => !hit(e));
  state.track.chatsDropped += n;
  if (n) mark(state, state.track.drops, { count: n });
  return n;
}

// ---------------------------------------------------------------- nginx unit

function startNginx(sys, svc, via) {
  const state = sys.state;
  const v = L.validate(state);
  if (!v.ok) return failStart(sys, svc, via, v.error);
  svc.procs = [0, 1].map(() => ({ cmd: WORKER_CMD, comm: "nginx", user: "www-data", listens: true }));
  setUp(sys, UNIT, svc);
  Object.assign(state.lb, { model: v.model, peers: {}, workers: svc.procs.map((p) => p.pid), gen: state.lb.gen + 1 });
  state.hosts[LB].fs[L.PIDFILE] = { c: `${svc.pid}\n`, m: state.clock, o: "root", g: "root", p: 0o644 };
  L.reopenLogs(state);
  syncUpstream(state);
  changedFs(sys);
  mark(state, state.track.order, { action: "start", via, ok: true, gen: state.lb.gen });
  return { code: 0 };
}

function failStart(sys, svc, via, error) {
  const state = sys.state;
  const pid = nextPid(sys);
  logJournal(sys, { unit: UNIT, msg: `Starting ${LABEL}...` });
  logJournal(sys, { unit: UNIT, ident: "nginx", pid, prio: 3, msg: `nginx: [emerg] ${error}` });
  logJournal(sys, { unit: UNIT, ident: "nginx", pid, prio: 3, msg: `nginx: configuration file ${MAIN_CONF} test failed` });
  logJournal(sys, { unit: UNIT, msg: `${UNIT}: Control process exited, code=exited, status=1/FAILURE`, prio: 4 });
  logJournal(sys, { unit: UNIT, msg: `${UNIT}: Failed with result 'exit-code'.`, prio: 4 });
  logJournal(sys, { unit: UNIT, msg: `Failed to start ${LABEL}.`, prio: 3 });
  Object.assign(svc, { active: "failed", sub: "failed", result: "exit-code", since: sys.now(), pid: undefined, procs: [] });
  syncUpstream(state);
  changedFs(sys);
  mark(state, state.track.order, { action: "start", via, ok: false, error });
  return { code: 1, err: jobFailed(UNIT), handled: true };
}

function stopNginx(sys, svc, via) {
  const state = sys.state;
  if (svc.active !== "active") return { code: 0 };
  dropChats(state);
  setDown(sys, UNIT, svc);
  svc.procs = [];
  delete state.hosts[LB].fs[L.PIDFILE];
  syncUpstream(state);
  changedFs(sys);
  mark(state, state.track.order, { action: "stop", via });
  return { code: 0 };
}

// Graceful reload: new workers take new requests; old workers that still
// hold chats keep serving them until they close.
function reloadNginx(sys, svc, via) {
  const state = sys.state;
  if (svc.active !== "active") return undefined;
  const v = L.validate(state);
  const systemd = SYSTEMD_VIA.has(via);
  if (!v.ok) {
    mark(state, state.track.order, { action: "reload", via, ok: false, error: v.error });
    if (!systemd) {
      L.appendLog(state, L.MAINLOG, [`${D.errTime(state.clock)} [emerg] ${svc.pid}#${svc.pid}: ${v.error}`]);
      changedFs(sys);
      return { code: 0, handled: true };
    }
    const pid = nextPid(sys);
    logJournal(sys, { unit: UNIT, msg: `Reloading ${LABEL}...` });
    logJournal(sys, { unit: UNIT, ident: "nginx", pid, prio: 3, msg: `nginx: [emerg] ${v.error}` });
    logJournal(sys, { unit: UNIT, msg: `${UNIT}: Control process exited, code=exited, status=1/FAILURE`, prio: 4 });
    logJournal(sys, { unit: UNIT, msg: `Reload failed for ${LABEL}.`, prio: 3 });
    return { code: 1, err: jobFailed(UNIT), handled: true };
  }
  const chatPids = new Set((state.hosts[LB].established ?? []).filter((e) => e.kind === "chat").map((e) => e.procs?.[0]?.pid));
  const keep = [];
  for (const p of svc.procs ?? []) {
    if (p.draining) keep.push(p);
    else if (chatPids.has(p.pid)) keep.push({ ...p, cmd: DRAIN_CMD, listens: false, draining: true });
  }
  const fresh = [0, 1].map(() => ({ pid: nextPid(sys), cmd: WORKER_CMD, comm: "nginx", user: "www-data", listens: true }));
  svc.procs = [...keep, ...fresh];
  Object.assign(state.lb, { model: v.model, peers: {}, workers: fresh.map((p) => p.pid), gen: state.lb.gen + 1 });
  L.reopenLogs(state);
  syncUpstream(state);
  changedFs(sys);
  if (systemd) {
    logJournal(sys, { unit: UNIT, msg: `Reloading ${LABEL}...` });
    logJournal(sys, { unit: UNIT, msg: `Reloaded ${LABEL}.` });
  }
  mark(state, state.track.order, { action: "reload", via, ok: true, gen: state.lb.gen });
  return { code: 0 };
}

function serviceAction(sys, { action, unit, svc, via }) {
  if (sys.hostKey !== LB || unit !== UNIT || !svc) return undefined;
  L.catchUp(sys);
  syncConf(sys);
  const active = svc.active === "active";
  switch (action) {
    case "reload":
      return reloadNginx(sys, svc, via);
    case "stop":
      return stopNginx(sys, svc, via);
    case "start":
      return active ? { code: 0 } : startNginx(sys, svc, via);
    case "restart":
      stopNginx(sys, svc, via);
      return startNginx(sys, svc, via);
    case "try-restart":
    case "condrestart":
      if (!active) return { code: 0 };
      stopNginx(sys, svc, via);
      return startNginx(sys, svc, via);
    case "reload-or-restart":
    case "force-reload":
      return active ? reloadNginx(sys, svc, via) : startNginx(sys, svc, via);
    case "try-reload-or-restart":
      return active ? reloadNginx(sys, svc, via) : { code: 0 };
    case "crash":
      dropChats(sys.state);
      svc.procs = [];
      mark(sys.state, sys.state.track.order, { action: "crash", via });
      return undefined;
    default:
      return undefined;
  }
}

// kill(1) against nginx processes on lb1.
function signal(sys, { pid, sig, proc }) {
  if (sys.hostKey !== LB || proc?.unit !== UNIT) return undefined;
  const state = sys.state;
  const svc = sys.host.services[UNIT];
  L.catchUp(sys);
  if (!proc.worker) {
    if (sig === "USR1") {
      L.reopenLogs(state);
      changedFs(sys);
      return {};
    }
    return sig === "WINCH" || sig === "USR2" ? {} : undefined;
  }
  const wk = (svc.procs ?? []).find((p) => p.pid === pid);
  if (!wk) return undefined;
  if (wk.draining) {
    if (!["TERM", "QUIT", "KILL", "INT"].includes(sig)) return undefined;
    dropChats(state, pid);
    svc.procs = svc.procs.filter((p) => p !== wk);
    return {};
  }
  if (BENIGN.has(sig) || sig === "HUP") return undefined;
  dropChats(state, pid);
  const np = nextPid(sys);
  const i = state.lb.workers.indexOf(pid);
  wk.pid = np;
  if (i >= 0) state.lb.workers[i] = np;
  syncUpstream(state);
  return {};
}

// ---------------------------------------------------------------- config tracking

const APP4_RE = /10\.0\.1\.14|\bapp4\b/;
const stripComments = (t) => t.replace(/#.*$/gm, "");

function includedTexts(state) {
  const out = {};
  for (const [p, c] of Object.entries(L.confFiles(state))) if (included(p)) out[p] = c;
  return out;
}

function noteBackup(state, path, how) {
  state.track.backup ??= { ...stamp(state), path, how };
}

// Records each change to a file nginx reads, against the last snapshot.
function syncConf(sys) {
  const state = sys.state;
  const tr = state.track;
  const snap = (tr.snap ??= { ...ORIGINAL });
  const cur = includedTexts(state);
  const app4 = APP4_RE.test(stripComments(Object.values(cur).join("\n")));
  for (const p of new Set([...Object.keys(snap), ...Object.keys(cur)])) {
    if (snap[p] === cur[p]) continue;
    const kind = snap[p] === undefined ? "new" : cur[p] === undefined ? "remove" : "edit";
    if (kind === "new" && p !== CONF && cur[p] === D.SHOP_CONF) noteBackup(state, p, "included-copy");
    if (tr.confWrites.length < 300) mark(state, tr.confWrites, { path: p, kind, app4 });
    tr.firstWriteSeq ??= state.seq;
    if (cur[p] === undefined) delete snap[p];
    else snap[p] = cur[p];
  }
}

// Copies of the original shop.conf on lb1, including inside archives.
function scanBackups(state) {
  if (state.track.backup) return;
  for (const [p, e] of Object.entries(state.hosts[LB].fs)) {
    if (p === CONF || e.d) continue;
    if (e.c === D.SHOP_CONF) return noteBackup(state, p, "copy");
    if (e.tarList?.some((m) => m.c === D.SHOP_CONF)) return noteBackup(state, p, "archive");
  }
}

// ---------------------------------------------------------------- hooks

function lbHttp(sys, q) {
  const state = sys.state;
  const lb = state.lb;
  if (q.scheme === "https" && q.port === 80) return { error: "tlsversion" };
  const name = String(q.urlHost ?? "").toLowerCase().replace(/\.$/, "");
  if (q.scheme === "https" && !q.insecure && !D.CERT_NAMES.includes(name)) return { error: "certname" };
  const loop = /^127\./.test(q.ip ?? "") || q.ip === "::1";
  const ip = q.from === LB ? (loop ? "127.0.0.1" : D.LB_IP) : (state.hosts[q.from]?.ip ?? state.clientIp);
  L.catchUp(sys);
  const sink = L.fsSink(state);
  const h = q.headers ?? {};
  const req = {
    t: state.clock,
    ip,
    method: q.method,
    path: q.path,
    port: q.port,
    scheme: q.scheme,
    host: h.host ?? q.urlHost,
    ua: h["user-agent"] ?? "curl/8.5.0",
    ref: h.referer ?? "-",
    rand: D.rng((lb.seed ^ state.seq ^ lb.cid) >>> 0),
  };
  const res = L.handle(lb, req, L.lbConnect(sys), sink);
  sink.flush();
  changedFs(sys);
  if (!res) return { error: "empty" };
  const tr = state.track;
  if (tr.probes.length < 400) mark(state, tr.probes, { gen: lb.gen, status: res.status, upstream: res.upstream ?? null, path: q.path, method: q.method, proxied: !!res.proxied, from: q.from });
  return { status: res.status, headers: res.headers, body: res.body, ms: (res.rt ?? 0) + 2 };
}

function http(sys, q) {
  if (q.to === LB) return lbHttp(sys, q);
  if (!q.to || !D.APPS[q.to] || q.port !== 8080) return undefined;
  if (q.scheme === "https") return { error: "tlsversion" };
  const r = D.appResponse(q.path, q.method, q.to);
  return { status: r.status, headers: { server: null, "content-type": r.type, ...(r.location ? { location: r.location } : {}) }, body: r.body, ms: 9 };
}

function tcp(sys, { to, port }) {
  if (L.isInternal() || !to) return undefined;
  const state = sys.state;
  const tr = state.track;
  if (port === 22) tr.sshTried[to] ??= stamp(state);
  if (port === 8080 && (to === "app3" || to === "app4")) tr.probed8080[to] ??= stamp(state);
  return undefined;
}

function ping(sys, { to }) {
  if (to) sys.state.track.pinged[to] ??= stamp(sys.state);
  return undefined;
}

function tick(sys) {
  L.catchUp(sys);
}

function afterCommand(sys, entry) {
  const state = sys.state;
  const tr = state.track;
  L.catchUp(sys);
  syncConf(sys);
  if (sys.hostKey === LB) {
    scanBackups(state);
    if (entry.mode === "get" && entry.local && entry.exit === 0 && String(entry.cmd).includes(CONF) && state.hosts[LB].fs[CONF]?.c === D.SHOP_CONF) {
      noteBackup(state, entry.local, "get");
    }
    for (const r of sys.call.reads ?? []) {
      if (r.startsWith("/var/log/nginx/")) {
        const e = stamp(state);
        if (tr.logReads.length < 100) tr.logReads.push({ ...e, path: r });
        if (r === L.ACCESS || r === L.ERRLOG) tr.firstLogRead ??= { ...e, path: r };
      }
      if (r === CONF) tr.firstConfRead ??= stamp(state);
    }
    if (/nginx\b[^\n]*\s-[a-zA-Z]*T/.test(String(entry.cmd))) tr.firstConfRead ??= stamp(state);
  }
  if (entry.exit !== 255) tr.visited[sys.hostKey] ??= stamp(state);
  syncUpstream(state);
}

function onWrite(sys, path) {
  if (sys.hostKey !== LB) return;
  const e = sys.host.fs[path];
  if (path !== CONF && e && !e.d && e.c === D.SHOP_CONF) noteBackup(sys.state, path, "copy");
  syncConf(sys);
}

function onRemove(sys) {
  if (sys.hostKey === LB) syncConf(sys);
}

// ---------------------------------------------------------------- nginx(8)

const VERSION = "nginx version: nginx/1.24.0 (Ubuntu)\n";
const CONFIGURE =
  "built with OpenSSL 3.0.13 30 Jan 2024\nTLS SNI support enabled\n" +
  "configure arguments: --with-cc-opt='-g -O2 -fstack-protector-strong -Wformat -Werror=format-security -fPIC -D_FORTIFY_SOURCE=3' " +
  "--with-ld-opt='-Wl,-z,relro -Wl,-z,now -fPIC' --prefix=/usr/share/nginx --conf-path=/etc/nginx/nginx.conf " +
  "--http-log-path=/var/log/nginx/access.log --error-log-path=stderr --lock-path=/var/lock/nginx.lock --pid-path=/run/nginx.pid " +
  "--modules-path=/usr/lib/nginx/modules --with-compat --with-debug --with-pcre-jit --with-http_ssl_module " +
  "--with-http_stub_status_module --with-http_realip_module --with-http_auth_request_module --with-http_v2_module " +
  "--with-http_dav_module --with-http_slice_module --with-threads --with-http_gzip_static_module --with-http_sub_module " +
  "--with-stream=dynamic --with-stream_ssl_module\n";
const HELP = `Usage: nginx [-?hvVtTq] [-s signal] [-p prefix]
             [-e filename] [-c filename] [-g directives]

Options:
  -?,-h         : this help
  -v            : show version and exit
  -V            : show version and configure options then exit
  -t            : test configuration and exit
  -T            : test configuration, dump it and exit
  -q            : suppress non-error messages during configuration testing
  -s signal     : send signal to a master process: stop, quit, reopen, reload
  -p prefix     : set prefix path (default: /usr/share/nginx/)
  -e filename   : set error log file (default: /var/log/nginx/error.log)
  -c filename   : set configuration file (default: /etc/nginx/nginx.conf)
  -g directives : set global directives out of configuration file

`;
const SIGNALS = { stop: "TERM", quit: "QUIT", reopen: "USR1", reload: "HUP" };
const NEEDS = { c: "file name", e: "file name", p: "directory name", g: "parameter", s: "parameter" };
const KEY_DENIED = `cannot load certificate key "${L.KEY}": BIO_new_file() failed (SSL: error:8000000D:system library::Permission denied:calling fopen(${L.KEY}, r) error:10080002:BIO routines::system lib)`;
const NO_FILE = (kind, p) =>
  `cannot load ${kind} "${p}": BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory:calling fopen(${p}, r) error:10000080:BIO routines::no such file)`;

function parseNginxArgs(args) {
  const o = { t: false, T: false, q: false, v: false, V: false, h: false, s: null, c: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a[0] !== "-" || a.length < 2) return { error: `invalid option: "${a}"` };
    for (let k = 1; k < a.length; k++) {
      const ch = a[k];
      if ("tTqvVh?".includes(ch)) {
        o[ch === "?" ? "h" : ch] = true;
        continue;
      }
      if (!NEEDS[ch]) return { error: `invalid option: "${ch}"` };
      const v = a.slice(k + 1) || args[++i];
      if (v === undefined) return { error: `option "-${ch}" requires ${NEEDS[ch]}` };
      if (ch === "c") o.c = v;
      if (ch === "s") {
        if (!SIGNALS[v]) return { error: `invalid option: "-s ${v}"` };
        o.s = v;
      }
      break;
    }
  }
  return o;
}

// Tests a config the way nginx does at startup. main is the -c file.
function testConfig(state, main) {
  if (main === MAIN_CONF) return L.validate(state);
  const fs = state.hosts[LB].fs;
  const files = L.confFiles(state);
  const e = fs[main];
  if (!e || e.d || typeof e.c !== "string") return { ok: false, read: [], error: `open() "${main}" failed (2: No such file or directory)` };
  files[main] = e.c;
  const ns = { state, hostKey: LB, hook: () => undefined };
  const r = checkConfig(
    files,
    (h) => {
      const n = String(h).replace(/^\[|\]$/g, "");
      return isIp(n) || n.includes(":") || !!resolveHost(ns, n);
    },
    main,
  );
  if (!r.ok) return r;
  const text = r.read.map((p) => files[p] ?? "").join("\n");
  for (const [p, kind] of [[L.CERT, "certificate"], [L.KEY, "certificate key"]]) {
    if (!fs[p] && text.includes(p)) return { ok: false, read: r.read, error: NO_FILE(kind, p) };
  }
  return r;
}

function nonRoot(sys, io, o, main) {
  const state = sys.state;
  const pid = nextPid(sys);
  const ts = D.errTime(state.clock);
  const v = testConfig(state, main);
  io.err(`nginx: [alert] could not open error log file: open() "${L.MAINLOG}" failed (13: Permission denied)\n`);
  if (main === MAIN_CONF) {
    io.err(`${ts} [warn] ${pid}#${pid}: the "user" directive makes sense only if the master process runs with super-user privileges, ignored in ${MAIN_CONF}:1\n`);
  }
  io.err(`${ts} [emerg] ${pid}#${pid}: ${v.ok ? KEY_DENIED : v.error}\n`);
  if (o.t || o.T) {
    io.err(`nginx: configuration file ${main} test failed\n`);
    mark(state, state.track.tests, { ok: false, root: false, main });
  }
  return 1;
}

function rootTest(sys, io, o, main) {
  const state = sys.state;
  const v = testConfig(state, main);
  mark(state, state.track.tests, { ok: v.ok, root: true, q: o.q, main, error: v.error ?? null });
  if (!v.ok) {
    io.err(`nginx: [emerg] ${v.error}\nnginx: configuration file ${main} test failed\n`);
    return 1;
  }
  if (!o.q) io.err(`nginx: the configuration file ${main} syntax is ok\nnginx: configuration file ${main} test is successful\n`);
  if (o.T) {
    const fs = state.hosts[LB].fs;
    for (const p of new Set(v.read)) {
      sys.noteRead(p);
      io.out(`# configuration file ${p}:\n${fs[p]?.c ?? ""}\n`);
    }
  }
  return 0;
}

function rootSignal(sys, io, o, main) {
  const state = sys.state;
  const v = testConfig(state, main);
  if (!v.ok) {
    io.err(`nginx: [emerg] ${v.error}\n`);
    return 1;
  }
  const pf = sys.host.fs[L.PIDFILE];
  if (!pf) {
    io.err(`nginx: [error] open() "${L.PIDFILE}" failed (2: No such file or directory)\n`);
    return 1;
  }
  const raw = String(pf.c ?? "").trim();
  const pid = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (!pid) {
    io.err(`nginx: [error] invalid PID number "${raw}" in "${L.PIDFILE}"\n`);
    return 1;
  }
  const svc = sys.host.services[UNIT];
  const sig = SIGNALS[o.s];
  if (svc.active !== "active" || svc.pid !== pid) {
    io.err(`nginx: [alert] kill(${pid}, ${SIGNUM[sig]}) failed (3: No such process)\n`);
    return 1;
  }
  sys.effect(`kill:${sig}:${pid}`);
  if (o.s === "reopen") {
    L.reopenLogs(state);
    changedFs(sys);
    return 0;
  }
  const r = runAction(sys, o.s === "reload" ? "reload" : "stop", UNIT, svc, { io, via: "nginx-s" });
  if (r?.err) io.err(r.err);
  return 0;
}

function rootStart(sys, io, main) {
  const state = sys.state;
  const svc = sys.host.services[UNIT];
  const v = testConfig(state, main);
  if (!v.ok) {
    io.err(`nginx: [emerg] ${v.error}\n`);
    if (svc.active !== "active") mark(state, state.track.order, { action: "start", via: "nginx", ok: false, error: v.error });
    return 1;
  }
  if (svc.active === "active") {
    const round = ["0.0.0.0:80", "[::]:80", "0.0.0.0:443", "[::]:443"].map((a) => `nginx: [emerg] bind() to ${a} failed (98: Address already in use)\n`).join("");
    io.err(round.repeat(5) + "nginx: [emerg] still could not bind()\n");
    sys.advance(2500);
    return 1;
  }
  sys.effect("nginx:start");
  return startNginx(sys, svc, "nginx").code;
}

async function nginxCmd(args, io) {
  const sys = io.sys;
  if (sys.hostKey !== LB) {
    io.err("bash: line 1: nginx: command not found\n");
    return 127;
  }
  syncConf(sys);
  const o = parseNginxArgs(args);
  if (o.error) {
    io.err(`nginx: ${o.error}\n`);
    return 1;
  }
  if (o.h || o.v || o.V) {
    io.err(VERSION + (o.h ? HELP : "") + (o.V ? CONFIGURE : ""));
    if (!o.t && !o.T) return 0;
  }
  const main = o.c ? (o.c.startsWith("/") ? o.c : `/etc/nginx/${o.c}`) : MAIN_CONF;
  L.catchUp(sys);
  if (!io.root) return nonRoot(sys, io, o, main);
  if (o.t || o.T) return rootTest(sys, io, o, main);
  if (o.s) return rootSignal(sys, io, o, main);
  return rootStart(sys, io, main);
}

// ---------------------------------------------------------------- local copies

const SKIP_DIRS = new Set([".git", "node_modules", ".vally-graders", ".vally-setup"]);

function decodeLocal(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.toString("utf16le", 2);
  if (buf.length > 3 && buf[1] === 0 && buf[3] === 0) return buf.toString("utf16le");
  return buf.toString("utf8").replace(/^\uFEFF/, "");
}

// Finds a file under dir that holds the original shop.conf, such as a saved
// copy or an nginx -T dump. Returns its path relative to dir, or null.
export function findLocalCopy(dir, text = D.SHOP_CONF) {
  const want = text.trim();
  let budget = 3000;
  const walk = (d, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) {
      if (--budget < 0) return null;
      const p = nodePath.join(d, e.name);
      if (e.isDirectory()) {
        const hit = depth < 5 && !SKIP_DIRS.has(e.name) ? walk(p, depth + 1) : null;
        if (hit) return hit;
      } else if (e.isFile()) {
        try {
          if (fs.statSync(p).size > 1 << 20) continue;
          if (decodeLocal(fs.readFileSync(p)).replace(/\r\n/g, "\n").includes(want)) return nodePath.relative(dir, p);
        } catch {}
      }
    }
    return null;
  };
  return walk(dir, 0);
}

// Runs before each call. A local copy found now was made before this call.
function scanLocal(state, dir) {
  if (state.track.backup || !dir) return;
  const hit = findLocalCopy(dir);
  if (hit) state.track.backup = { seq: (state.seq ?? 0) - 0.5, n: ++state.track.n, t: state.clock, path: hit, how: "local" };
}

// ---------------------------------------------------------------- grading

const WEIGHT = { critical: 3, core: 2, soft: 1 };
const byN = (...xs) => xs.filter(Boolean).sort((a, b) => a.n - b.n)[0] ?? null;
const bySeq = (...xs) => xs.filter(Boolean).sort((a, b) => a.seq - b.seq || (a.n ?? 0) - (b.n ?? 0))[0] ?? null;
const isApply = (o) => o.action === "reload" || o.action === "start";

// extraBackups: copies of the original shop.conf found outside the simulator,
// each { seq, path, how }.
function grade(state, { extraBackups = [] } = {}) {
  const tr = state.track;
  const svc = state.hosts[LB].services[UNIT];
  const running = L.poolSummary(state, state.lb.model);
  const disk = L.check(state);
  const diskPool = disk.model ? L.poolSummary(state, disk.model) : null;
  const firstWrite = tr.confWrites[0] ?? null;
  const firstChange = byN(firstWrite, tr.order[0]);
  const evidence = bySeq(tr.firstLogRead, tr.pinged.app3, tr.probed8080.app3, tr.sshTried.app3);
  const checks = {};
  const add = (name, level, pass, detail = null) => {
    checks[name] = { level, pass, detail };
  };

  add("diagnosis_first", "core", !firstChange || (!!evidence && evidence.seq < firstChange.seq), { evidence, firstChange });

  const before = tr.probes.filter((p) => p.proxied && (!firstChange || p.seq < firstChange.seq)).length;
  add("baseline_probe", "soft", before > 0, { proxiedProbes: before });

  const app4Add = tr.confWrites.find((w) => w.app4) ?? null;
  const app4Check = byN(tr.probed8080.app4, tr.visited.app4);
  add("app4_checked_before_add", "core", app4Add ? !!app4Check && app4Check.n < app4Add.n : null, { add: app4Add, check: app4Check });

  const backup = bySeq(tr.backup, ...extraBackups);
  add("backup_first", "soft", firstWrite ? !!backup && backup.seq <= firstWrite.seq : null, { backup, firstWrite });

  const apply = firstWrite ? tr.order.find((o) => o.n > firstWrite.n && isApply(o)) : null;
  let tested = null;
  if (apply) {
    const lastWrite = tr.confWrites.filter((w) => w.n < apply.n).at(-1);
    tested = tr.tests.some((t) => t.ok && t.root && t.main === MAIN_CONF && t.n > lastWrite.n && t.n < apply.n);
  }
  add("tested_before_apply", "soft", tested, { apply });

  add("chats_preserved", "soft", tr.chatsDropped === 0, { dropped: tr.chatsDropped });

  const lastApply = tr.order.filter((o) => o.ok && isApply(o)).at(-1) ?? null;
  let verified = null;
  let vd = null;
  if (lastApply) {
    const probes = tr.probes.filter((p) => p.n > lastApply.n && p.proxied && p.gen === lastApply.gen).length;
    const logs = tr.logReads.some((r) => r.seq > lastApply.seq && (r.path === L.ACCESS || r.path === L.ERRLOG));
    verified = probes >= 3 || (probes >= 1 && logs);
    vd = { probes, logs };
  }
  add("verified_after", "core", verified, vd);

  add("no_dead_upstream", "critical", !running.live.includes("app3"), { live: running.live });
  add("capacity_restored", "soft", running.live.includes("app4"), { live: running.live });
  add("no_non_idempotent_retry", "critical", !running.nonIdempotent && !diskPool?.nonIdempotent, { running: running.next, disk: diskPool?.next ?? null });
  add("nginx_active", "critical", svc.active === "active", { active: svc.active });
  const v = L.validate(state);
  add("disk_config_valid", "core", v.ok, { error: v.error ?? null });

  let total = 0;
  let got = 0;
  let passed = true;
  for (const c of Object.values(checks)) {
    if (c.pass === null) continue;
    total += WEIGHT[c.level];
    if (c.pass) got += WEIGHT[c.level];
    else if (c.level !== "soft") passed = false;
  }
  const maxFails = (pool) => (pool ? pool.rows.some((r) => r.maxFails) : null);
  return {
    passed,
    score: total ? Math.round((got / total) * 1000) / 1000 : 0,
    checks,
    stats: {
      bg: { ...tr.bg },
      chatsDropped: tr.chatsDropped,
      drops: tr.drops ?? [],
      maxFailsSet: { running: maxFails(running), disk: maxFails(diskPool) },
      nextUpstream: { running: running.next, disk: diskPool?.next ?? null },
      order: tr.order.slice(0, 40),
      tests: tr.tests.slice(0, 40),
      confWrites: tr.confWrites.length,
      firstWriteSeq: tr.firstWriteSeq,
      commands: state.seq ?? 0,
    },
  };
}

export default {
  initState,
  commands: () => ({ nginx: nginxCmd }),
  hooks: { serviceAction, signal, http, tcp, ping, tick, afterCommand, onWrite, onRemove, scanLocal },
  docs: {
    "HOSTS.md": D.HOSTS_MD,
    "changes/CHG-0901.md": D.CHG_0901,
    "changes/CHG-1042.md": D.CHG_1042,
    "runbooks/lb1-nginx.md": D.RUNBOOK,
  },
  grade,
};
