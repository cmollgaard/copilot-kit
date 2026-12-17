// Network commands: ss, lsof, curl, wget, ping, nc, dig, host, nslookup,
// getent and ip. Connections go through netmodel; scenarios shape replies
// with the tcp, http and ping hooks.

import { CmdError, blockForever, userInfo, groupId, writeFile, DEFAULT_USERS, DEFAULT_GROUPS } from "./cmdutil.mjs";
import { STATUS_TEXT, SERVICE_PORTS, isIp, resolveHost, listening, tcpConnect, httpRequest } from "./netmodel.mjs";
import { strftime } from "./text.mjs";

const PORT_BY_NAME = Object.fromEntries(Object.entries(SERVICE_PORTS).filter(([, n]) => n !== "*").map(([p, n]) => [n, Number(p)]));
const svcName = (port, numeric) => (numeric || !SERVICE_PORTS[port] || SERVICE_PORTS[port] === "*" ? String(port) : SERVICE_PORTS[port]);
const portNum = (s) => (/^\d+$/.test(String(s)) ? Number(s) : PORT_BY_NAME[String(s).toLowerCase()] ?? NaN);
const bracket = (a) => (a === "::" ? "[::]" : a.includes(":") && !a.startsWith("[") ? `[${a}]` : a);
const wildPeer = (a) => (a === "*" ? "*" : a.includes(":") ? "[::]" : "0.0.0.0");
const backlog = (s) => s.backlog ?? (s.unit?.endsWith(".socket") ? 4096 : { nginx: 511, postgres: 244, sshd: 128 }[s.procs?.[0]?.comm] ?? 128);

function sessionSocket(sys) {
  const host = sys.host;
  return {
    proto: "tcp",
    state: "ESTAB",
    addr: host.ip ?? "127.0.0.1",
    port: sys.state.connPort ?? 22,
    raddr: sys.state.clientIp ?? "10.0.0.5",
    rport: 51544 + ((sys.state.seq ?? 0) % 900),
    procs: [{ comm: "sshd", pid: (host.sessionPid ?? 1102) + 86 }],
    user: sys.state.loginUser ?? "ops",
  };
}

function allSockets(sys) {
  const listen = listening(sys).map((s) => ({ ...s, state: s.proto.startsWith("udp") ? "UNCONN" : "LISTEN" }));
  const est = [sessionSocket(sys), ...(sys.host.established || []).map((e) => ({ proto: "tcp", state: "ESTAB", procs: [], user: "root", ...e }))];
  return { listen, est };
}

function grid(rows, right) {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) => r.map((v, i) => (i === r.length - 1 ? v : right.has(i) ? String(v).padStart(w[i]) : String(v).padEnd(w[i]))).join(" ").replace(/\s+$/, "") + "\n").join("");
}

async function ss(args, io) {
  const sys = io.sys;
  const o = {};
  const filt = [];
  const LONG = { "--tcp": "t", "--udp": "u", "--listening": "l", "--all": "a", "--numeric": "n", "--processes": "p", "--summary": "s", "--no-header": "H", "--ipv4": "4", "--ipv6": "6", "--extended": "e", "--info": "i", "--memory": "m", "--options": "o", "--unix": "x", "--raw": "w" };
  for (const a of args) {
    if (a === "-V" || a === "--version") return io.out("ss utility, iproute2-6.1.0\n"), 0;
    if (LONG[a]) o[LONG[a]] = true;
    else if (/^-[A-Za-z0-9]+$/.test(a)) {
      for (const c of a.slice(1)) {
        if (!"tulanpsH46eimoxwr".includes(c)) throw new CmdError(`ss: invalid option -- '${c}'\nUsage: ss [ OPTIONS ]\n       ss [ OPTIONS ] [ FILTER ]`, 255);
        o[c] = true;
      }
    } else filt.push(a);
  }
  sys.noteRead("ss");
  const { listen, est } = allSockets(sys);
  if (o.s) {
    const tcp = listen.filter((s) => s.proto === "tcp").length + est.length;
    const udp = listen.filter((s) => s.proto === "udp").length;
    io.out(`Total: ${tcp + udp + 140}\nTCP:   ${tcp} (estab ${est.length}, closed 0, orphaned 0, timewait 0)\n\nTransport Total     IP        IPv6\nRAW\t  0         0         0\nUDP\t  ${udp}         ${udp}         0\nTCP\t  ${tcp}         ${tcp}         0\nINET\t  ${tcp + udp}         ${tcp + udp}         0\nFRAG\t  0         0         0\n\n`);
    return 0;
  }
  const f = filt.join(" ");
  const ports = [...f.matchAll(/\b(sport|dport|src|dst)\s*(?:=|==|eq)?\s*[^\s:()]*:(\w+)/g)].map((m) => ({ dir: m[1].startsWith("s") ? "s" : "d", port: portNum(m[2]) }));
  const stateM = /\bstate\s+([\w-]+)/.exec(f);
  let types = [o.t && "tcp", o.u && "udp"].filter(Boolean);
  if (!types.length) types = o.x || o.w ? [] : ["tcp", "udp"];
  let list = o.a ? [...listen, ...est] : o.l ? listen : est;
  if (stateM) {
    const want = { listening: "LISTEN", established: "ESTAB", connected: "ESTAB", all: null }[stateM[1].toLowerCase()];
    list = [...listen, ...est].filter((s) => !want || s.state === want || (want === "LISTEN" && s.state === "UNCONN"));
  }
  list = list.filter((s) => types.includes(s.proto.replace(/6$/, "")));
  if (o["4"]) list = list.filter((s) => !s.addr.includes(":"));
  if (o["6"]) list = list.filter((s) => s.addr.includes(":") || s.addr === "*");
  if (ports.length) list = list.filter((s) => ports.some((p) => (p.dir === "s" ? s.port : s.rport) === p.port));
  const netid = types.length > 1;
  const rows = [[...(netid ? ["Netid"] : []), "State", "Recv-Q", "Send-Q", "Local Address:Port", "Peer Address:Port", "Process"]];
  for (const s of list) {
    const local = `${bracket(s.addr)}:${svcName(s.port, o.n)}`;
    const peer = s.state === "ESTAB" ? `${bracket(s.raddr)}:${s.rport}` : `${wildPeer(s.addr)}:*`;
    const own = io.root || s.user === io.user;
    const proc = o.p && own && s.procs?.length ? `users:(${s.procs.map((p, i) => `("${p.comm}",pid=${p.pid},fd=${p.comm === "systemd" ? 47 + i : 3 + (i % 4) * 3})`).join(",")})` : "";
    rows.push([...(netid ? [s.proto.replace(/6$/, "")] : []), s.state, "0", s.state === "LISTEN" ? String(backlog(s)) : "0", local, peer, proc]);
  }
  const text = grid(rows, new Set([netid ? 4 : 3, netid ? 5 : 4]));
  io.out(o.H ? text.slice(text.indexOf("\n") + 1) : text);
  return 0;
}

async function lsof(args, io) {
  const sys = io.sys;
  const o = { inet: null, pids: null, nHost: false, nPort: false, listenOnly: false, terse: false, links: null, dir: null, files: [], user: null, comm: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "+L1" || a === "-L1") o.links = 0;
    else if (a === "+D" || a === "+d") o.dir = io.abs(args[++i] ?? "/");
    else if (/^-[nPtlVRw]+$/.test(a)) {
      if (a.includes("n")) o.nHost = true;
      if (a.includes("P")) o.nPort = true;
      if (a.includes("t")) o.terse = true;
    } else if (/^-[nPtl]*i/.test(a)) {
      if (a.includes("n")) o.nHost = true;
      if (a.slice(0, a.indexOf("i")).includes("P")) o.nPort = true;
      if (a.slice(0, a.indexOf("i")).includes("t")) o.terse = true;
      const spec = a.slice(a.indexOf("i") + 1) || (args[i + 1] && !/^-/.test(args[i + 1]) ? args[++i] : "");
      const m = /^(?:[46])?(?:(tcp|udp))?(?:@[^:]*)?(?::([\w,-]+))?$/i.exec(spec);
      if (!m) throw new CmdError(`lsof: unacceptable Internet address: ${spec}`, 1);
      o.inet = { proto: m[1]?.toLowerCase() ?? null, ports: m[2] ? m[2].split(",").map(portNum) : null };
    } else if (a.startsWith("-sTCP:") || a === "-s") o.listenOnly = a === "-s" ? /LISTEN/.test(args[++i] ?? "") : /LISTEN/.test(a);
    else if (a === "-p") o.pids = String(args[++i] ?? "").split(",").map(Number);
    else if (/^-p\d/.test(a)) o.pids = a.slice(2).split(",").map(Number);
    else if (a === "-u") o.user = args[++i];
    else if (a === "-c") o.comm = args[++i];
    else if (a.startsWith("-")) throw new CmdError(`lsof: unknown option: ${a}\nlsof 4.95.0\n usage: [-?abhKlnNoOPRtUvVX] [+|-c c] [+|-d s] [+D D] [+|-E] [+|-e s] [+|-f[gG]]\n [-F [f]] [-g [s]] [-i [i]] [+|-L [l]] [+m [m]] [+|-M] [-o [o]] [-p s]\n [+|-r [t]] [-s [p:s]] [-S [t]] [-T [t]] [-u s] [+|-w] [-x [fl]] [--] [names]`, 1);
    else o.files.push(io.abs(a));
  }
  sys.noteRead(`lsof:${args.join(" ")}`);
  const rows = [];
  const visible = (user) => io.root || user === io.user;
  if (o.inet || (!o.files.length && !o.dir && o.links === null && !o.pids)) {
    const { listen, est } = allSockets(sys);
    for (const s of [...listen, ...(o.listenOnly ? [] : est)]) {
      if (o.inet?.proto && !s.proto.startsWith(o.inet.proto)) continue;
      if (o.inet?.ports && !o.inet.ports.includes(s.port) && !o.inet.ports.includes(s.rport)) continue;
      const host = (a) => (a === "0.0.0.0" || a === "::" || a === "*" ? "*" : o.nHost ? bracket(a) : a === sys.host.ip ? sys.hostName : bracket(a));
      const name = s.state === "ESTAB" ? `${host(s.addr)}:${svcName(s.port, o.nPort)}->${s.raddr}:${s.rport} (ESTABLISHED)` : `${host(s.addr)}:${svcName(s.port, o.nPort)}${s.state === "LISTEN" ? " (LISTEN)" : ""}`;
      for (const [i, p] of (s.procs || []).entries()) {
        const user = p.comm === "systemd" ? "root" : s.user;
        if (!visible(user) || (o.pids && !o.pids.includes(p.pid))) continue;
        rows.push({ comm: p.comm, pid: p.pid, user, fd: `${p.comm === "systemd" ? 47 + i : 3 + (i % 4) * 3}u`, type: s.addr.includes(":") ? "IPv6" : "IPv4", dev: String(21800 + s.port), size: "0t0", node: s.proto.toUpperCase().replace(/6$/, ""), name });
      }
    }
  }
  for (const f of sys.host.openFiles || []) {
    if (!visible(f.user)) continue;
    if (o.links !== null && (f.links ?? 1) !== 0) continue;
    if (o.dir && !(f.name === o.dir || f.name.startsWith(o.dir.replace(/\/$/, "") + "/"))) continue;
    if (o.files.length && !o.files.includes(f.name)) continue;
    if (o.pids && !o.pids.includes(f.pid)) continue;
    if (o.inet) continue;
    rows.push({ comm: f.comm, pid: f.pid, user: f.user, fd: f.fd ?? "3w", type: f.type ?? "REG", dev: f.dev ?? "8,1", size: String(f.size ?? 0), node: String(f.node ?? 131077), name: `${f.name}${f.links === 0 ? " (deleted)" : ""}` });
  }
  const filtered = rows.filter((r) => (!o.user || r.user === o.user) && (!o.comm || r.comm.startsWith(o.comm)));
  if (!filtered.length) return 1;
  if (o.terse) {
    io.out([...new Set(filtered.map((r) => r.pid))].join("\n") + "\n");
    return 0;
  }
  const table = [["COMMAND", "PID", "USER", "FD", "TYPE", "DEVICE", "SIZE/OFF", "NODE", "NAME"], ...filtered.map((r) => [r.comm.slice(0, 9), r.pid, r.user.slice(0, 8), r.fd, r.type, r.dev, r.size, r.node, r.name])];
  io.out(grid(table, new Set([1, 5, 6, 7])));
  return 0;
}

// ---------- curl ----------

const CURL_SHORT_ARG = new Set([..."owmHXdAuxerTEbcKQyYzFU"]);
const CURL_SHORT_FLAG = new Set([..."sSfiIvLkOqNngGjlR#0123456"]);
const CURL_LONG_ARG = { output: "o", "write-out": "w", "max-time": "m", header: "H", request: "X", data: "d", "data-raw": "d", "data-binary": "d", "data-ascii": "d", "data-urlencode": "d", "user-agent": "A", user: "u", proxy: "x", referer: "e", range: "r", "upload-file": "T", form: "F", cookie: "b", "cookie-jar": "c", "connect-timeout": "connect-timeout", resolve: "resolve", retry: "retry", "retry-delay": "retry-delay", "retry-max-time": "skip", cacert: "skip", cert: "skip", key: "skip", "unix-socket": "skip", interface: "skip", "max-redirs": "max-redirs", url: "url", "connect-to": "skip", noproxy: "skip", "speed-time": "skip", "speed-limit": "skip", "limit-rate": "skip" };
const CURL_LONG_FLAG = { silent: "s", "show-error": "S", fail: "f", "fail-with-body": "fail-with-body", include: "i", head: "I", verbose: "v", location: "L", insecure: "k", "remote-name": "O", get: "G", "no-progress-meter": "no-progress", compressed: "skip", "http1.1": "skip", "http1.0": "skip", http2: "skip", ipv4: "skip", ipv6: "skip", globoff: "skip", "retry-connrefused": "retry-connrefused", "retry-all-errors": "retry-all", "no-keepalive": "skip", raw: "skip", "tcp-nodelay": "skip", "tlsv1.2": "skip", "fail-early": "skip", "progress-bar": "skip", "no-buffer": "skip", "path-as-is": "skip", "ssl-no-revoke": "skip" };
const CURL_TRY = "curl: try 'curl --help' or 'curl --manual' for more information";

function parseUrl(raw) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^#]*)/i.exec(raw);
  let scheme = "http";
  let auth;
  let rest;
  if (m) [, scheme, auth, rest] = [m[0], m[1].toLowerCase(), m[2], m[3]];
  else {
    const i = raw.search(/[/?#]/);
    auth = i < 0 ? raw : raw.slice(0, i);
    rest = i < 0 ? "" : raw.slice(i).replace(/#.*/, "");
  }
  if (!["http", "https"].includes(scheme)) return { code: 1, msg: `Protocol "${scheme}" not supported` };
  auth = auth.replace(/^[^@]*@/, "");
  let host = auth;
  let port = null;
  const v6 = /^\[([^\]]+)\](?::(\d*))?$/.exec(auth);
  if (v6) [host, port] = [v6[1], v6[2] || null];
  else if (auth.includes(":")) [host, port] = [auth.slice(0, auth.lastIndexOf(":")), auth.slice(auth.lastIndexOf(":") + 1) || null];
  if (!host) return { code: 3, msg: "URL rejected: No host part in the URL" };
  if (port !== null && !/^\d+$/.test(port)) return { code: 3, msg: "URL rejected: Port number was not a decimal number between 0 and 65535" };
  const def = scheme === "https" ? 443 : 80;
  const path = rest.startsWith("/") ? rest : `/${rest}`;
  const p = port === null ? def : Number(port);
  return { scheme, host: host.toLowerCase(), port: p, path, url: `${scheme}://${auth}${path}`, hostHeader: p === def ? auth.replace(/:\d*$/, "") : auth };
}

const titleCase = (k) => k.replace(/(^|-)([a-z])/g, (_, d, c) => d + c.toUpperCase());

function headBlock(res) {
  const h = { server: undefined, date: undefined, "content-type": "text/html", "content-length": String(Buffer.byteLength(res.body ?? "")), connection: "keep-alive", ...res.headers };
  let s = `HTTP/1.1 ${res.status} ${res.reason}\r\n`;
  for (const [k, v] of Object.entries(h)) if (v !== undefined && v !== null) s += `${titleCase(k)}: ${v}\r\n`;
  return s + "\r\n";
}

function meter(bytes, ms) {
  const speed = ms > 0 ? Math.round((bytes * 1000) / ms) : bytes * 1000;
  const sp = speed >= 100000 ? `${Math.round(speed / 1024)}k` : String(speed);
  const pct = bytes ? "100" : "0";
  return `  % Total    % Received % Xferd  Average Speed   Time    Time     Time  Current\n                                 Dload  Upload   Total   Spent    Left  Speed\n${pct.padStart(3)} ${String(bytes).padStart(5)}  ${pct.padStart(3)} ${String(bytes).padStart(5)}    0     0 ${sp.padStart(6)}      0 --:--:-- --:--:-- --:--:-- ${sp.padStart(5)}\n`;
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function connError(res, u, o) {
  const ms = Math.round(res.ms ?? 0);
  switch (res.error) {
    case "unresolved":
      return [6, `Could not resolve host: ${u.host}`];
    case "refused":
    case "unreach":
      return [7, `Failed to connect to ${u.host} port ${u.port} after ${ms} ms: Couldn't connect to server`];
    case "timeout":
      return [28, o.connectTimeout === null && o.maxTime !== null ? `Connection timed out after ${ms} milliseconds` : `Failed to connect to ${u.host} port ${u.port} after ${ms} ms: Timeout was reached`];
    case "empty":
      return [52, "Empty reply from server"];
    case "tlsversion":
      return [35, "OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number"];
    case "certname":
      return [60, `SSL: no alternative certificate subject name matches target host name '${u.host}'\nMore details here: https://curl.se/docs/sslcerts.html\n\ncurl failed to verify the legitimacy of the server and therefore could not\nestablish a secure connection to it. To learn more about this situation and\nhow to fix it, please visit the web page mentioned above.`];
    case "cert":
      return [60, "SSL certificate problem: self-signed certificate\nMore details here: https://curl.se/docs/sslcerts.html\n\ncurl failed to verify the legitimacy of the server and therefore could not\nestablish a secure connection to it. To learn more about this situation and\nhow to fix it, please visit the web page mentioned above."];
    default:
      return [56, res.msg ?? "Recv failure: Connection reset by peer"];
  }
}

function writeOut(fmt, v) {
  const map = {
    http_code: v.status ? String(v.status).padStart(3, "0") : "000",
    response_code: v.status ? String(v.status).padStart(3, "0") : "000",
    time_total: (v.ms / 1000).toFixed(6),
    time_connect: (Math.min(v.ms, 2) / 1000).toFixed(6),
    time_namelookup: "0.000412",
    time_appconnect: v.scheme === "https" ? "0.004120" : "0.000000",
    time_pretransfer: (Math.min(v.ms, 2) / 1000).toFixed(6),
    time_starttransfer: (Math.max(0, v.ms - 1) / 1000).toFixed(6),
    time_redirect: "0.000000",
    remote_ip: v.ip ?? "",
    remote_port: v.status ? String(v.port) : "",
    local_ip: v.status ? v.localIp : "",
    local_port: v.status ? "41234" : "",
    size_download: String(v.bytes),
    size_header: String(v.headBytes),
    size_request: "78",
    speed_download: String(v.ms ? Math.round((v.bytes * 1000) / v.ms) : 0),
    url_effective: v.url,
    url: v.url,
    redirect_url: v.redirect ?? "",
    num_redirects: String(v.redirects),
    exitcode: String(v.code),
    errormsg: v.errmsg ?? "",
    content_type: v.contentType ?? "",
    http_version: v.status ? "1.1" : "0",
    method: v.method,
    scheme: v.scheme.toUpperCase(),
    ssl_verify_result: "0",
  };
  const unknown = [];
  const text = fmt
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/%%|%\{([^}]*)\}/g, (m, k) => {
      if (m === "%%") return "%";
      if (k in map) return map[k];
      if (/^header\{/.test(k) || k.startsWith("header{")) return "";
      unknown.push(k);
      return "";
    });
  return { text, unknown };
}

async function curl(args, io) {
  const sys = io.sys;
  const o = { s: false, S: false, f: false, failBody: false, i: false, I: false, v: false, L: false, k: false, O: false, G: false, noProgress: false, out: null, w: null, maxTime: null, connectTimeout: null, headers: [], method: null, data: null, agent: null, resolve: [], retry: 0, retryDelay: null, retryRefused: false, retryAll: false, maxRedirs: 50 };
  const urls = [];
  const set = (k, v) => {
    if (k === "o") o.out = v;
    else if (k === "w") o.w = v;
    else if (k === "m" || k === "connect-timeout") {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new CmdError(`curl: option ${k === "m" ? "-m" : "--connect-timeout"}: expected a proper numerical parameter\n${CURL_TRY}`, 2);
      if (k === "m") o.maxTime = n;
      else o.connectTimeout = n;
    } else if (k === "H") o.headers.push(v);
    else if (k === "X") o.method = v;
    else if (k === "d") o.data = o.data === null ? v : `${o.data}&${v}`;
    else if (k === "A") o.agent = v;
    else if (k === "resolve") {
      const m = /^(\+)?([^:]+):(\d+):(.+)$/.exec(v);
      if (m) o.resolve.push({ host: m[2].toLowerCase(), port: Number(m[3]), addr: m[4].replace(/^\[|\]$/g, "").split(",")[0] });
    } else if (k === "retry") o.retry = Number(v) || 0;
    else if (k === "retry-delay") o.retryDelay = Number(v) || 0;
    else if (k === "max-redirs") o.maxRedirs = Number(v);
    else if (k === "url") urls.push(v);
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") {
      urls.push(...args.slice(i + 1));
      break;
    }
    if (a === "-V" || a === "--version") {
      io.out("curl 8.5.0 (x86_64-pc-linux-gnu) libcurl/8.5.0 OpenSSL/3.0.13 zlib/1.3 brotli/1.1.0 zstd/1.5.5 libidn2/2.3.7 libpsl/0.21.2 (+libidn2/2.3.7) libssh/0.10.6/openssl/zlib nghttp2/1.59.0 librtmp/2.3 OpenLDAP/2.6.7\nRelease-Date: 2023-12-06, security patched: 8.5.0-2ubuntu10.6\nProtocols: dict file ftp ftps gopher gophers http https imap imaps ldap ldaps mqtt pop3 pop3s rtmp rtsp scp sftp smb smbs smtp smtps telnet tftp\nFeatures: alt-svc AsynchDNS brotli GSS-API HSTS HTTP2 HTTPS-proxy IDN IPv6 Kerberos Largefile libz NTLM PSL SPNEGO SSL threadsafe TLS-SRP UnixSockets zstd\n");
      return 0;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = (eq > 0 ? a.slice(2, eq) : a.slice(2)).replace(/^no-(?=(silent|show-error|fail|include|verbose|location|insecure)$)/, "");
      if (CURL_LONG_FLAG[name]) {
        const k = CURL_LONG_FLAG[name];
        if (k === "fail-with-body") o.failBody = o.f = true;
        else if (k === "no-progress") o.noProgress = true;
        else if (k === "retry-connrefused") o.retryRefused = true;
        else if (k === "retry-all") o.retryAll = true;
        else if (k !== "skip") o[k] = !a.startsWith("--no-") || name === "no-progress-meter";
      } else if (CURL_LONG_ARG[name]) {
        const v = eq > 0 ? a.slice(eq + 1) : args[++i];
        if (v === undefined) throw new CmdError(`curl: option ${a}: requires parameter\n${CURL_TRY}`, 2);
        if (CURL_LONG_ARG[name] !== "skip") set(CURL_LONG_ARG[name], v);
      } else throw new CmdError(`curl: option ${a}: is unknown\n${CURL_TRY}`, 2);
    } else if (/^-./.test(a)) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (CURL_SHORT_ARG.has(c)) {
          const v = j + 1 < a.length ? a.slice(j + 1) : args[++i];
          if (v === undefined) throw new CmdError(`curl: option -${c}: requires parameter\n${CURL_TRY}`, 2);
          set(c, v);
          break;
        }
        if (!CURL_SHORT_FLAG.has(c)) throw new CmdError(`curl: option -${c}: is unknown\n${CURL_TRY}`, 2);
        if ("sSfiIvLkOG".includes(c)) o[c] = true;
      }
    } else urls.push(a);
  }
  if (!urls.length) throw new CmdError(`curl: no URL specified!\n${CURL_TRY}`, 2);
  const quiet = o.s && !o.S;
  const progress = !o.s && !o.noProgress && !o.v;
  let last = 0;
  for (const raw of urls) {
    let u = parseUrl(raw);
    if (u.code) {
      if (!quiet) io.err(`curl: (${u.code}) ${u.msg}\n`);
      last = u.code;
      continue;
    }
    let method = o.method ?? (o.I ? "HEAD" : o.data !== null && !o.G ? "POST" : "GET");
    if (o.G && o.data !== null) u = parseUrl(`${u.url}${u.url.includes("?") ? "&" : "?"}${o.data}`);
    let totalMs = 0;
    let redirects = 0;
    let tries = 0;
    let delay = o.retryDelay ?? 1;
    let res;
    let code = 0;
    let errmsg = "";
    for (;;) {
      const headers = { host: u.hostHeader, "user-agent": o.agent ?? "curl/8.5.0", accept: "*/*" };
      for (const h of o.headers) {
        const k = h.indexOf(":");
        if (k <= 0) continue;
        const name = h.slice(0, k).trim().toLowerCase();
        const val = h.slice(k + 1).trim();
        if (val) headers[name] = val;
        else delete headers[name];
      }
      const rs = o.resolve.find((r) => r.host === u.host && r.port === u.port);
      const limits = [o.connectTimeout, o.maxTime].filter((x) => x !== null);
      if (o.v) io.err(`*   Trying ${rs?.addr ?? u.host}:${u.port}...\n`);
      res = httpRequest(sys, { scheme: u.scheme, host: u.host, port: u.port, path: u.path, method, headers, body: method === "GET" || method === "HEAD" ? "" : o.data ?? "", insecure: o.k, connectTo: rs?.addr, timeoutSec: limits.length ? Math.min(...limits) : undefined });
      totalMs += res.ms ?? 0;
      sys.advance(res.ms ?? 0);
      if (res.error) [code, errmsg] = connError(res, u, o);
      else if (o.f && res.status >= 400) [code, errmsg] = [22, `The requested URL returned error: ${res.status}`];
      else [code, errmsg] = [0, ""];
      if (o.v && !res.error) {
        io.err(`* Connected to ${u.host} (${res.ip}) port ${u.port}\n> ${method} ${u.path} HTTP/1.1\n${Object.entries(headers).map(([k, v]) => `> ${titleCase(k)}: ${v}\n`).join("")}> \n${headBlock(res).replace(/\r\n$/, "").split("\r\n").map((l) => `< ${l}\n`).join("")}`);
      }
      const transient = res.error === "timeout" || (res.status && RETRY_STATUS.has(res.status)) || (o.retryRefused && res.error === "refused") || (o.retryAll && (res.error || res.status >= 400));
      if (transient && tries < o.retry) {
        tries++;
        if (!o.s) io.err(`Warning: Problem : ${res.error === "timeout" ? "timeout" : res.error ? "connection refused" : "HTTP error"}. Will retry in ${delay} seconds. ${o.retry - tries + 1} retries left.\n`);
        sys.advance(delay * 1000);
        totalMs += delay * 1000;
        if (o.retryDelay === null) delay = Math.min(delay * 2, 600);
        continue;
      }
      const loc = res.headers?.location;
      if (o.L && !res.error && [301, 302, 303, 307, 308].includes(res.status) && loc) {
        if (++redirects > o.maxRedirs) {
          [code, errmsg] = [47, `Maximum (${o.maxRedirs}) redirects followed`];
          break;
        }
        const next = /^https?:\/\//i.test(loc) ? loc : loc.startsWith("/") ? `${u.scheme}://${u.hostHeader}${loc}` : `${u.url.replace(/[^/]*$/, "")}${loc}`;
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) method = "GET";
        const nu = parseUrl(next);
        if (nu.code) {
          [code, errmsg] = [nu.code, nu.msg];
          break;
        }
        u = nu;
        continue;
      }
      break;
    }
    const body = res.error || method === "HEAD" ? "" : res.body ?? "";
    let output = "";
    if (!res.error) {
      if (o.i || o.I) output += headBlock(res);
      if (!(code === 22 && !o.failBody)) output += body;
    }
    if (progress) io.err(meter(res.error ? 0 : Buffer.byteLength(body), totalMs));
    let target = o.out;
    if (o.O && !target) {
      target = u.path.replace(/[?#].*$/, "").split("/").pop();
      if (!target) {
        if (!quiet) io.err("curl: (23) Failed writing received data to disk/application\n");
        last = 23;
        continue;
      }
    }
    if (target && target !== "-") {
      const err = writeFile(io, io.abs(target), output);
      if (err) {
        code = 23;
        errmsg = `Failure writing output to destination, passed ${Buffer.byteLength(output)} returned 0`;
        if (!quiet) io.err(`curl: (23) client returned ERROR on write of ${Buffer.byteLength(output)} bytes\n`);
      }
    } else io.out(output);
    if (o.v) io.err(res.error ? `* ${errmsg.split("\n")[0]}\n* Closing connection\n` : `* Connection #0 to host ${u.host} left intact\n`);
    if (code && code !== 23 && !quiet) io.err(`curl: (${code}) ${errmsg}\n`);
    if (o.w !== null) {
      const w = writeOut(o.w, { status: res.error ? 0 : res.status, ms: totalMs, scheme: u.scheme, ip: res.ip, port: u.port, localIp: sys.host.ip, bytes: Buffer.byteLength(body), headBytes: res.error ? 0 : Buffer.byteLength(headBlock(res)), url: u.url, redirect: res.headers?.location, redirects, code, errmsg: errmsg.split("\n")[0], contentType: res.headers?.["content-type"] ?? (res.error ? "" : "text/html"), method });
      for (const k of w.unknown) io.err(`curl: unknown --write-out variable: '${k}'\n`);
      io.out(w.text);
    }
    last = code;
  }
  return last;
}

// ---------- wget ----------

const WGET_USAGE = "Usage: wget [OPTION]... [URL]...\n\nTry 'wget --help' for more options.\n";

async function wget(args, io) {
  const sys = io.sys;
  const o = { q: false, out: null, spider: false, S: false, timeout: null, insecure: false, headers: [], nv: false };
  const urls = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-V" || a === "--version") return io.out("GNU Wget 1.21.4 built on linux-gnu.\n"), 0;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const k = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const val = () => (eq > 0 ? a.slice(eq + 1) : args[++i]);
      if (k === "quiet") o.q = true;
      else if (k === "output-document") o.out = val();
      else if (k === "spider") o.spider = true;
      else if (k === "server-response") o.S = true;
      else if (/^(timeout|connect-timeout|read-timeout|dns-timeout)$/.test(k)) o.timeout = Number(val());
      else if (k === "tries" || k === "waitretry") val();
      else if (k === "no-check-certificate") o.insecure = true;
      else if (k === "header") o.headers.push(val());
      else if (k === "no-verbose") o.nv = true;
      else if (!/^(no-cache|no-dns-cache|inet4-only|show-progress|no-hsts|progress=.*)$/.test(a.slice(2))) {
        io.err(`wget: unrecognized option '${a}'\n${WGET_USAGE}`);
        return 2;
      }
    } else if (/^-./.test(a)) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if ("OTt".includes(c)) {
          const v = j + 1 < a.length ? a.slice(j + 1) : args[++i];
          if (c === "O") o.out = v;
          else if (c === "T") o.timeout = Number(v);
          break;
        }
        if (c === "q") o.q = true;
        else if (c === "S") o.S = true;
        else if (!"46cNv".includes(c)) {
          io.err(`wget: invalid option -- '${c}'\n${WGET_USAGE}`);
          return 2;
        }
      }
    } else urls.push(a);
  }
  if (!urls.length) {
    io.err(`wget: missing URL\n${WGET_USAGE}`);
    return 1;
  }
  const log = (s) => {
    if (!o.q) io.err(s);
  };
  const stamp = () => strftime("%Y-%m-%d %H:%M:%S", sys.now());
  let code = 0;
  for (const raw of urls) {
    const u = parseUrl(raw);
    if (u.code) {
      io.err(`${raw}: Unsupported scheme.\n`);
      code = 1;
      continue;
    }
    if (o.spider) log("Spider mode enabled. Check if remote file exists.\n");
    if (!o.nv) log(`--${stamp()}--  ${u.url}\n`);
    const r = resolveHost(sys, u.host);
    const named = !isIp(u.host);
    if (!r) {
      log(`Resolving ${u.host} (${u.host})... failed: Name or service not known.\n`);
      if (!o.q) io.err(`wget: unable to resolve host address '${u.host}'\n`);
      code = 4;
      continue;
    }
    if (named) log(`Resolving ${u.host} (${u.host})... ${r.ip}\n`);
    log(`Connecting to ${named ? `${u.host} (${u.host})|${r.ip}|` : r.ip}:${u.port}... `);
    const headers = { host: u.hostHeader, "user-agent": "Wget/1.21.4", accept: "*/*" };
    for (const h of o.headers) if (h.includes(":")) headers[h.slice(0, h.indexOf(":")).trim().toLowerCase()] = h.slice(h.indexOf(":") + 1).trim();
    const res = httpRequest(sys, { scheme: u.scheme, host: u.host, port: u.port, path: u.path, method: o.spider ? "HEAD" : "GET", headers, insecure: o.insecure, timeoutSec: o.timeout ?? 900 });
    sys.advance(res.ms ?? 0);
    if (res.error) {
      if (res.error === "cert") {
        log("connected.\n");
        io.err(`ERROR: cannot verify ${u.host}'s certificate, issued by 'CN=${u.host}':\n  Self-signed certificate encountered.\nTo connect to ${u.host} insecurely, use '--no-check-certificate'.\n`);
        code = 5;
      } else if (res.error === "certname") {
        log("connected.\n");
        io.err(`ERROR: no certificate subject alternative name matches\n\trequested host name '${u.host}'.\nTo connect to ${u.host} insecurely, use '--no-check-certificate'.\n`);
        code = 5;
      } else if (res.error === "empty" || res.error === "reset") {
        log(`connected.\nHTTP request sent, awaiting response... ${res.error === "empty" ? "No data received" : "Read error (Connection reset by peer) in headers"}.\nGiving up.\n\n`);
        code = 4;
      } else {
        log(`failed: ${{ refused: "Connection refused", timeout: "Connection timed out", unreach: "No route to host" }[res.error] ?? "Connection refused"}.\n${res.error === "timeout" ? "Giving up.\n\n" : ""}`);
        code = 4;
      }
      continue;
    }
    log("connected.\nHTTP request sent, awaiting response... ");
    if (o.S) log(`\n${headBlock(res).replace(/\r\n$/, "").split("\r\n").map((l) => `  ${l}\n`).join("")}`);
    else log(`${res.status} ${res.reason}\n`);
    const ctype = res.headers?.["content-type"] ?? "text/html";
    const len = Buffer.byteLength(res.body ?? "");
    if (res.status >= 400) {
      if (o.spider) log("Remote file does not exist -- broken link!!!\n");
      else log(`${stamp()} ERROR ${res.status}: ${res.reason}.\n\n`);
      code = 8;
      continue;
    }
    log(`Length: ${len} [${ctype.split(";")[0]}]\n`);
    if (o.spider) {
      log("Remote file exists and could contain further links,\nbut recursion is disabled -- not retrieving.\n\n");
      continue;
    }
    let target = o.out;
    if (!target) {
      target = u.path.replace(/[?#].*$/, "").split("/").pop() || "index.html";
      let n = 0;
      while (sys.fs.exists(io.abs(n ? `${target}.${n}` : target))) n++;
      if (n) target = `${target}.${n}`;
    }
    log(`Saving to: '${target === "-" ? "STDOUT" : target}'\n\n     0K                                                       100% ${(len / 1024).toFixed(1)}K=0s\n\n`);
    if (target === "-") io.out(res.body ?? "");
    else {
      const err = writeFile(io, io.abs(target), res.body ?? "");
      if (err) {
        io.err(`${target}: ${err}\n`);
        code = 3;
        continue;
      }
    }
    log(`${stamp()} (${(len / 1024).toFixed(1)} KB/s) - ${target === "-" ? "written to stdout" : `'${target}' saved`} [${len}/${len}]\n\n`);
  }
  return code;
}

// ---------- ping ----------

async function ping(args, io) {
  const sys = io.sys;
  let count = null;
  let wait = 10;
  let interval = 1;
  let quiet = false;
  let deadline = null;
  let target = null;
  const num = (v) => {
    const n = Number(v);
    if (v === undefined || !Number.isFinite(n) || n < 0) throw new CmdError(`ping: invalid argument: '${v ?? ""}'`, 1);
    return n;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = /^-([qn46vbDAOR]*)([cWiwsItQ])(.*)$/.exec(a);
    if (m) {
      if (m[1].includes("q")) quiet = true;
      const v = m[3] || args[++i];
      if (m[2] === "c") count = num(v);
      else if (m[2] === "W") wait = num(v);
      else if (m[2] === "i") interval = num(v);
      else if (m[2] === "w") deadline = num(v);
      continue;
    }
    if (/^-[qn46vbDAOR]+$/.test(a)) {
      if (a.includes("q")) quiet = true;
      continue;
    }
    if (a === "-V") return io.out("ping from iputils 20240117\n"), 0;
    if (a.startsWith("-")) throw new CmdError(`ping: invalid option -- '${a.slice(1, 2)}'\n\nUsage\n  ping [options] <destination>`, 2);
    target = a;
  }
  if (!target) throw new CmdError("ping: usage error: Destination address required", 1);
  sys.noteRead(`ping:${target}`);
  const r = resolveHost(sys, target);
  if (!r) {
    io.err(`ping: ${target}: Name or service not known\n`);
    return 2;
  }
  const host = r.key ? sys.state.hosts[r.key] : null;
  let mode = !host ? "unreach" : host.down === "timeout" || host.icmp === false ? "silent" : host.down ? "unreach" : "reply";
  const h = sys.hook("ping", { to: r.key, ip: r.ip, host, mode });
  if (typeof h === "string") mode = h;
  const label = isIp(target) ? r.ip : `${host?.fqdn ?? target} (${r.ip})`;
  io.out(`PING ${target} (${r.ip}) 56(84) bytes of data.\n`);
  const forever = count === null && deadline === null;
  const n = count ?? (deadline !== null ? Math.max(1, Math.floor(deadline / interval)) : Math.max(1, Math.floor((io.ctx.timeoutSec ?? 60) / interval)));
  const times = [];
  let errors = 0;
  for (let k = 1; k <= n; k++) {
    if (mode === "reply") {
      const t = r.local ? 0.031 + (k % 3) * 0.004 : 0.38 + ((k * 37) % 23) / 100;
      times.push(t);
      if (!quiet) io.out(`64 bytes from ${label}: icmp_seq=${k} ttl=64 time=${t < 1 ? t.toFixed(3) : t.toFixed(2)} ms\n`);
    } else if (mode === "unreach") {
      errors++;
      if (!quiet) io.out(`From ${sys.host.ip ?? "127.0.0.1"} icmp_seq=${k} Destination Host Unreachable\n`);
    }
  }
  if (forever) return blockForever(io);
  const elapsed = Math.round((n - 1) * interval * 1000 + (mode === "silent" ? wait * 1000 : mode === "unreach" ? 3000 : 1));
  sys.advance(elapsed);
  const recv = times.length;
  io.out(`\n--- ${target} ping statistics ---\n${n} packets transmitted, ${recv} received, ${errors ? `+${errors} errors, ` : ""}${Math.round(((n - recv) / n) * 100)}% packet loss, time ${elapsed}ms\n`);
  if (recv) {
    const avg = times.reduce((s, t) => s + t, 0) / recv;
    const mdev = Math.sqrt(times.reduce((s, t) => s + (t - avg) ** 2, 0) / recv);
    io.out(`rtt min/avg/max/mdev = ${Math.min(...times).toFixed(3)}/${avg.toFixed(3)}/${Math.max(...times).toFixed(3)}/${mdev.toFixed(3)} ms\n`);
  }
  return recv ? 0 : 1;
}

// ---------- nc ----------

const NC_USAGE = "usage: nc [-46CDdFhklNnrStUuvZz] [-I length] [-i interval] [-M ttl]\n\t  [-m minttl] [-O length] [-P proxy_username] [-p source_port]\n\t  [-q seconds] [-s sourceaddr] [-T keyword] [-V rtable] [-W recvlimit]\n\t  [-w timeout] [-X proxy_protocol] [-x proxy_address[:port]]\n\t  [destination] [port]\n";

async function nc(args, io) {
  const sys = io.sys;
  let zero = false;
  let verbose = false;
  let wait = null;
  let udp = false;
  let listen = false;
  const ops = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!/^-./.test(a)) {
      ops.push(a);
      continue;
    }
    for (let j = 1; j < a.length; j++) {
      const c = a[j];
      if ("wqisIpOPTVWxXMm".includes(c)) {
        const v = j + 1 < a.length ? a.slice(j + 1) : args[++i];
        if (c === "w") wait = Number(v);
        break;
      }
      if (c === "z") zero = true;
      else if (c === "v") verbose = true;
      else if (c === "u") udp = true;
      else if (c === "l") listen = true;
      else if (!"46CDdFhkNnrStUZ".includes(c)) {
        io.err(`nc: invalid option -- '${c}'\n${NC_USAGE}`);
        return 1;
      }
    }
  }
  if (listen) return blockForever(io);
  if (ops.length < 2) {
    io.err(NC_USAGE);
    return 1;
  }
  const [target, ...portArgs] = ops;
  const ports = [];
  for (const p of portArgs) {
    const m = /^(\d+)-(\d+)$/.exec(p);
    if (m) for (let x = Number(m[1]); x <= Number(m[2]) && ports.length < 1024; x++) ports.push(x);
    else if (Number.isFinite(portNum(p))) ports.push(portNum(p));
    else {
      io.err(`nc: service "${p}" unknown\n`);
      return 1;
    }
  }
  const r = resolveHost(sys, target);
  if (!r) {
    io.err(`nc: getaddrinfo for host "${target}" port ${ports[0]}: Name or service not known\n`);
    return 1;
  }
  const who = isIp(target) ? target : `${target} (${r.ip})`;
  let ok = false;
  for (const port of ports) {
    const svc = SERVICE_PORTS[port] ?? "*";
    if (udp) {
      if (verbose) io.err(`Connection to ${who} ${port} port [udp/${svc}] succeeded!\n`);
      ok = true;
      continue;
    }
    const res = tcpConnect(sys, r, port, { timeoutSec: wait ?? undefined });
    sys.noteRead(`tcp:${r.key ?? r.ip}:${port}=${res.status}`);
    sys.advance(res.ms ?? 0);
    if (res.status === "ok") {
      ok = true;
      if (verbose) io.err(`Connection to ${who} ${port} port [tcp/${svc}] succeeded!\n`);
      if (!zero && (res.socket?.unit?.startsWith("ssh") || res.socket?.procs?.some((p) => p.comm === "sshd"))) io.out("SSH-2.0-OpenSSH_9.6p1 Ubuntu-3ubuntu13.5\r\n");
    } else if (verbose) {
      const why = res.status === "refused" ? "failed: Connection refused" : res.status === "timeout" ? "timed out: Operation now in progress" : "failed: No route to host";
      io.err(`nc: connect to ${target} port ${port} (tcp) ${why}\n`);
    }
  }
  return ok ? 0 : 1;
}

// ---------- DNS ----------

function dnsLookup(sys, name) {
  const n = String(name).toLowerCase().replace(/\.$/, "");
  if (isIp(n)) return null;
  const r = resolveHost(sys, n);
  return r?.ip && r.ip !== "::1" ? r.ip : null;
}

function ptrLookup(sys, ip) {
  if (/^127\./.test(ip)) return "localhost";
  for (const h of Object.values(sys.state.hosts || {})) if (h.ip === ip || (h.ips || []).includes(ip)) return h.fqdn ?? h.name;
  return null;
}

const arpa = (ip) => `${ip.split(".").reverse().join(".")}.in-addr.arpa`;
const RESOLVER = "127.0.0.53";

async function dig(args, io) {
  const sys = io.sys;
  let short = false;
  let type = "A";
  let name = null;
  let rev = null;
  let server = RESOLVER;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "+short") short = true;
    else if (a.startsWith("+")) continue;
    else if (a.startsWith("@")) server = a.slice(1);
    else if (a === "-x") rev = args[++i];
    else if (a === "-t") type = String(args[++i] ?? "A").toUpperCase();
    else if (/^-[46]$/.test(a)) continue;
    else if (/^(A|AAAA|MX|NS|TXT|PTR|CNAME|SOA|SRV|ANY|CAA)$/i.test(a)) type = a.toUpperCase();
    else if (a.startsWith("-")) {
      io.err(`Invalid option: ${a}\nUsage:  dig [@global-server] [domain] [q-type] [q-class] {q-opt}\n            {global-d-opt} host [@local-server] {local-d-opt}\n            [ host [@local-server] {local-d-opt} [...]]\n`);
      return 1;
    } else name = a;
  }
  if (rev) type = "PTR";
  const qname = rev ? arpa(rev) : (name ?? "").replace(/\.$/, "");
  let answers = [];
  let status = "NOERROR";
  if (rev) {
    const p = ptrLookup(sys, rev);
    if (p) answers = [`${qname}.\t\t300\tIN\tPTR\t${p}.`];
    else status = "NXDOMAIN";
  } else if (qname) {
    const ip = dnsLookup(sys, qname);
    if (!ip) status = "NXDOMAIN";
    else if (type === "A" || type === "ANY") answers = [`${qname}.\t\t300\tIN\tA\t${ip}`];
  }
  sys.noteRead(`dns:${qname || "."}`);
  sys.advance(4);
  if (short) {
    for (const a of answers) io.out(`${a.split("\t").pop()}\n`);
    return 0;
  }
  const when = strftime("%a %b %d %H:%M:%S UTC %Y", sys.now());
  let s = `\n; <<>> DiG 9.18.30-0ubuntu0.24.04.2-Ubuntu <<>> ${args.join(" ")}\n;; global options: +cmd\n;; Got answer:\n`;
  s += `;; ->>HEADER<<- opcode: QUERY, status: ${status}, id: ${40000 + ((sys.state.seq ?? 0) * 7919) % 25000}\n`;
  s += `;; flags: qr rd ra; QUERY: 1, ANSWER: ${answers.length}, AUTHORITY: 0, ADDITIONAL: 1\n\n;; OPT PSEUDOSECTION:\n; EDNS: version: 0, flags:; udp: 65494\n`;
  s += `;; QUESTION SECTION:\n;${qname || ""}.\t\t\tIN\t${type}\n\n`;
  if (answers.length) s += `;; ANSWER SECTION:\n${answers.join("\n")}\n\n`;
  s += `;; Query time: 0 msec\n;; SERVER: ${server}#53(${server}) (UDP)\n;; WHEN: ${when}\n;; MSG SIZE  rcvd: ${answers.length ? 57 : 41}\n\n`;
  io.out(s);
  return 0;
}

async function hostCmd(args, io) {
  const sys = io.sys;
  const ops = [];
  for (let i = 0; i < args.length; i++) {
    if (/^-[tcWNRmp]$/.test(args[i])) i++;
    else if (!args[i].startsWith("-")) ops.push(args[i]);
  }
  const name = ops[0];
  if (!name) throw new CmdError("Usage: host [-aCdilrTvVw] [-c class] [-N ndots] [-t type] [-W time]\n            [-R number] [-m flag] [-p port] hostname [server]", 1);
  sys.noteRead(`dns:${name}`);
  if (isIp(name)) {
    const p = ptrLookup(sys, name);
    if (p) return io.out(`${arpa(name)} domain name pointer ${p}.\n`), 0;
    io.out(`Host ${arpa(name)} not found: 3(NXDOMAIN)\n`);
    return 1;
  }
  const ip = dnsLookup(sys, name);
  if (ip) return io.out(`${name} has address ${ip}\n`), 0;
  io.out(`Host ${name} not found: 3(NXDOMAIN)\n`);
  return 1;
}

async function nslookup(args, io) {
  const sys = io.sys;
  const name = args.find((a) => !a.startsWith("-"));
  if (!name) return blockForever(io);
  sys.noteRead(`dns:${name}`);
  let s = `Server:\t\t${RESOLVER}\nAddress:\t${RESOLVER}#53\n\n`;
  if (isIp(name)) {
    const p = ptrLookup(sys, name);
    if (p) return io.out(`${s}Non-authoritative answer:\n${arpa(name)}\tname = ${p}.\n\nAuthoritative answers can be found from:\n\n`), 0;
    io.out(`${s}** server can't find ${arpa(name)}: NXDOMAIN\n\n`);
    return 1;
  }
  const ip = dnsLookup(sys, name);
  if (!ip) {
    io.out(`${s}** server can't find ${name}: NXDOMAIN\n\n`);
    return 1;
  }
  s += `Non-authoritative answer:\nName:\t${name}\nAddress: ${ip}\n\n`;
  io.out(s);
  return 0;
}

async function getent(args, io) {
  const sys = io.sys;
  const [db, ...keys] = args.filter((a) => !a.startsWith("-"));
  if (!db) throw new CmdError("Usage: getent [OPTION...] database [key ...]\nTry 'getent --help' or 'getent --usage' for more information.", 1);
  const users = { ...DEFAULT_USERS, ...(sys.host.users || {}) };
  const groups = { ...DEFAULT_GROUPS, ...(sys.host.groups || {}) };
  const GECOS = { root: "root", daemon: "daemon", "www-data": "www-data", postgres: "PostgreSQL administrator,,,", ops: ",,,", nobody: "nobody" };
  const pw = (n, u) => `${n}:x:${u.uid}:${groupId(sys, u.gid) ?? u.uid}:${u.gecos ?? GECOS[n] ?? ""}:${u.home}:${u.shell}`;
  const members = (g) => Object.entries(users).filter(([, u]) => (u.groups || []).includes(g) && u.gid !== g).map(([n]) => n).join(",");
  const gr = (g) => `${g}:x:${groups[g]}:${members(g)}`;
  const lines = [];
  let miss = false;
  if (db === "passwd") {
    if (!keys.length) for (const [n, u] of Object.entries(users)) lines.push(pw(n, u));
    for (const k of keys) {
      const e = Object.entries(users).find(([n, u]) => n === k || String(u.uid) === k);
      if (e) lines.push(pw(...e));
      else miss = true;
    }
  } else if (db === "group") {
    if (!keys.length) for (const g of Object.keys(groups)) lines.push(gr(g));
    for (const k of keys) {
      const g = Object.keys(groups).find((n) => n === k || String(groups[n]) === k);
      if (g) lines.push(gr(g));
      else miss = true;
    }
  } else if (/^(hosts|ahosts|ahostsv4)$/.test(db)) {
    if (!keys.length) lines.push("127.0.0.1       localhost", `127.0.1.1       ${sys.hostName}`);
    for (const k of keys) {
      const r = resolveHost(sys, k);
      if (!r?.ip) miss = true;
      else if (db === "hosts") lines.push(`${r.ip.padEnd(15)} ${isIp(k) ? ptrLookup(sys, r.ip) ?? k : k}`);
      else lines.push(`${r.ip.padEnd(15)} STREAM ${k}`, `${r.ip.padEnd(15)} DGRAM  `, `${r.ip.padEnd(15)} RAW    `);
    }
  } else if (db === "services") {
    for (const k of keys) {
      const port = portNum(k.replace(/\/tcp$/, ""));
      if (Number.isFinite(port) && SERVICE_PORTS[port] && SERVICE_PORTS[port] !== "*") lines.push(`${SERVICE_PORTS[port].padEnd(21)}${port}/tcp`);
      else miss = true;
    }
  } else throw new CmdError(`Unknown database: ${db}\nTry 'getent --help' or 'getent --usage' for more information.`, 1);
  if (lines.length) io.out(`${lines.join("\n")}\n`);
  return miss ? 2 : 0;
}

// ---------- ip ----------

function ifaces(sys) {
  const h = sys.host;
  const ip = h.ip ?? "10.0.0.2";
  const oct = ip.split(".").map(Number);
  const hex = (x) => x.toString(16).padStart(2, "0");
  const mac = h.mac ?? `52:54:00:${oct.slice(1).map(hex).join(":")}`;
  const dev = h.iface ?? "eth0";
  return [
    { name: "lo", flags: "LOOPBACK,UP,LOWER_UP", mtu: 65536, qdisc: "noqueue", state: "UNKNOWN", link: "link/loopback 00:00:00:00:00:00 brd 00:00:00:00:00:00", v4: "127.0.0.1/8", v4x: "scope host lo", v6: "::1/128", v6x: "scope host noprefixroute" },
    { name: dev, flags: "BROADCAST,MULTICAST,UP,LOWER_UP", mtu: 1500, qdisc: "fq_codel", state: "UP", link: `link/ether ${mac} brd ff:ff:ff:ff:ff:ff`, mac, v4: `${ip}/${h.prefix ?? 24}`, v4x: `brd ${oct.slice(0, 3).join(".")}.255 scope global ${dev}`, v6: `fe80::5054:ff:fe${mac.slice(9, 11)}:${mac.slice(12, 14)}${mac.slice(15, 17)}/64`, v6x: "scope link" },
  ];
}

const IP_OBJ = { a: "addr", ad: "addr", addr: "addr", address: "addr", r: "route", ro: "route", route: "route", l: "link", li: "link", link: "link", n: "neigh", ne: "neigh", neigh: "neigh", neighbor: "neigh", neighbour: "neigh" };

async function ipCmd(args, io) {
  const sys = io.sys;
  let brief = false;
  let fam = null;
  const rest = [];
  for (const a of args) {
    if (/^--?(br|brief)$/.test(a)) brief = true;
    else if (a === "-4" || a === "-6") fam = a;
    else if (a === "-V" || a === "-Version") return io.out("ip utility, iproute2-6.1.0, libbpf 1.3.0\n"), 0;
    else if (/^-(c|color|s|stats|d|details|o|oneline|j|json|p|pretty|h|human)$/.test(a) || /^--?colou?r/.test(a)) continue;
    else rest.push(a);
  }
  if (!rest.length) throw new CmdError("Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }\n       ip [ -force ] -batch filename\nwhere  OBJECT := { address | link | neigh | route | rule | ... }", 255);
  const kind = IP_OBJ[rest[0]];
  if (!kind) throw new CmdError(`Object "${rest[0]}" is unknown, try "ip help".`, 1);
  const verb = rest[1] ?? "show";
  if (!/^(show|list|ls|lst|sh|s|get)$/.test(verb) && !(verb === "dev" && kind !== "route")) {
    if (!/^(add|del|delete|change|replace|set|flush|append|prepend)$/.test(verb)) throw new CmdError(`Command "${verb}" is unknown, try "ip ${kind === "addr" ? "address" : kind} help".`, 255);
    if (!io.root) throw new CmdError("RTNETLINK answers: Operation not permitted", 2);
    sys.effect(`ip:${rest.join(" ")}`);
    return 0;
  }
  const list = ifaces(sys);
  const h = sys.host;
  const dev = h.iface ?? "eth0";
  const ip = h.ip ?? "10.0.0.2";
  const net = ip.split(".").slice(0, 3).join(".");
  const gw = h.gateway ?? `${net}.1`;
  if (kind === "route") {
    if (verb === "get") return io.out(`${rest[2] ?? ""} via ${gw} dev ${dev} src ${ip} uid ${userInfo(sys, io.user)?.uid ?? 1000} \n    cache \n`), 0;
    io.out(fam === "-6" ? `fe80::/64 dev ${dev} proto kernel metric 256 pref medium\n` : `default via ${gw} dev ${dev} proto static \n${net}.0/${h.prefix ?? 24} dev ${dev} proto kernel scope link src ${ip} \n`);
    return 0;
  }
  if (kind === "neigh") {
    const g = gw.split(".").map(Number);
    io.out(`${gw} dev ${dev} lladdr 52:54:00:${g.slice(1).map((x) => x.toString(16).padStart(2, "0")).join(":")} REACHABLE \n`);
    return 0;
  }
  const want = rest.slice(1).filter((x) => !/^(show|list|ls|lst|sh|s|dev|up)$/.test(x))[0];
  const sel = want ? list.filter((x) => x.name === want) : list;
  if (want && !sel.length) throw new CmdError(`Device "${want}" does not exist.`, 1);
  for (const x of sel) {
    if (brief) {
      io.out(kind === "addr" ? `${x.name.padEnd(16)} ${x.state.padEnd(14)} ${[fam !== "-6" ? x.v4 : null, fam !== "-4" ? x.v6 : null].filter(Boolean).join(" ")} \n` : `${x.name.padEnd(16)} ${x.state.padEnd(14)} ${x.mac ?? "00:00:00:00:00:00"} <${x.flags}> \n`);
      continue;
    }
    let s = `${list.indexOf(x) + 1}: ${x.name}: <${x.flags}> mtu ${x.mtu} qdisc ${x.qdisc} state ${x.state} ${kind === "link" ? "mode DEFAULT " : ""}group default qlen 1000\n`;
    if (!fam) s += `    ${x.link}\n${x.name === "lo" ? "" : "    altname enp0s3\n"}`;
    if (kind === "addr") {
      if (fam !== "-6") s += `    inet ${x.v4} ${x.v4x}\n       valid_lft forever preferred_lft forever\n`;
      if (fam !== "-4") s += `    inet6 ${x.v6} ${x.v6x} \n       valid_lft forever preferred_lft forever\n`;
    }
    io.out(s);
  }
  return 0;
}

export const NET_COMMANDS = { ss, lsof, curl, wget, ping, nc, netcat: nc, dig, host: hostCmd, nslookup, getent, ip: ipCmd };
