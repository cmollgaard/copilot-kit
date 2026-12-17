// Small nginx config parser and checker. It reports the errors `nginx -t`
// gives for this config family and builds a routing model for the proxy.

const KNOWN = new Set(
  (
    "user worker_processes pid include error_log events worker_connections multi_accept use http sendfile tcp_nopush tcp_nodelay " +
    "types_hash_max_size server_tokens default_type ssl_protocols ssl_prefer_server_ciphers ssl_ciphers ssl_session_cache " +
    "ssl_session_timeout ssl_session_tickets ssl_stapling ssl_stapling_verify ssl_dhparam access_log log_format gzip gzip_vary " +
    "gzip_proxied gzip_comp_level gzip_types upstream server keepalive keepalive_timeout keepalive_requests keepalive_time least_conn " +
    "ip_hash hash zone random map listen server_name return ssl_certificate ssl_certificate_key location proxy_pass " +
    "proxy_http_version proxy_set_header proxy_read_timeout proxy_send_timeout proxy_connect_timeout proxy_next_upstream " +
    "proxy_next_upstream_tries proxy_next_upstream_timeout proxy_buffering proxy_redirect proxy_intercept_errors root index " +
    "try_files add_header allow deny limit_req limit_req_zone client_max_body_size error_page resolver set if rewrite internal " +
    "expires alias stub_status real_ip_header set_real_ip_from types load_module worker_rlimit_nofile proxy_buffer_size proxy_buffers"
  ).split(" "),
);
const ONE_ARG = new Set(
  "worker_processes pid worker_connections sendfile tcp_nopush tcp_nodelay types_hash_max_size server_tokens default_type ssl_prefer_server_ciphers gzip keepalive proxy_pass proxy_http_version proxy_connect_timeout proxy_read_timeout proxy_send_timeout proxy_buffering ssl_certificate ssl_certificate_key include root client_max_body_size proxy_next_upstream_tries proxy_next_upstream_timeout keepalive_timeout".split(" "),
);
const TIME_ARG = new Set(["proxy_connect_timeout", "proxy_read_timeout", "proxy_send_timeout", "proxy_next_upstream_timeout", "keepalive_timeout"]);
const ON_OFF = new Set(["sendfile", "tcp_nopush", "tcp_nodelay", "gzip", "proxy_buffering", "ssl_prefer_server_ciphers"]);
const NEXT_UP = new Set(["error", "timeout", "invalid_header", "http_500", "http_502", "http_503", "http_504", "http_403", "http_404", "http_429", "non_idempotent", "off"]);
const SERVER_PARAM = /^(weight=\d+|max_fails=\d+|fail_timeout=\d+(ms|s|m|h)?|max_conns=\d+|slow_start=\d+s?|backup|down|resolve)$/;
const TIME = /^\d+(ms|s|m|h|d)?$/;

class ConfError extends Error {}
const fail = (msg, file, line) => {
  throw new ConfError(`${msg} in ${file}:${line}`);
};

function tokenize(text, file) {
  const toks = [];
  let line = 1;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n") {
      line++;
      i++;
    } else if (/\s/.test(ch)) i++;
    else if (ch === "#") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "{" || ch === "}" || ch === ";") {
      toks.push({ t: ch, line });
      i++;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      let v = "";
      const start = line;
      while (j < text.length && text[j] !== ch) {
        if (text[j] === "\\" && j + 1 < text.length) {
          const n = text[j + 1];
          v += n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "\r" : n;
          j += 2;
          continue;
        }
        if (text[j] === "\n") line++;
        v += text[j++];
      }
      if (j >= text.length) fail(`unexpected end of file, expecting ";" or "}"`, file, start);
      toks.push({ t: "w", v, line });
      i = j + 1;
    } else {
      let j = i;
      while (j < text.length && !/[\s;{}]/.test(text[j])) j++;
      toks.push({ t: "w", v: text.slice(i, j), line });
      i = j;
    }
  }
  return { toks, line };
}

export function parse(text, file) {
  const { toks, line: last } = tokenize(text, file);
  const root = { block: [] };
  const stack = [root];
  let cur = null;
  for (const tk of toks) {
    if (tk.t === "w") {
      (cur ??= { words: [] }).words.push(tk.v);
      continue;
    }
    if (tk.t === ";" || tk.t === "{") {
      if (!cur) fail(`unexpected "${tk.t}"`, file, tk.line);
      const d = { name: cur.words[0], args: cur.words.slice(1), file, line: tk.line };
      if (tk.t === "{") d.block = [];
      stack.at(-1).block.push(d);
      if (d.block) stack.push(d);
      cur = null;
      continue;
    }
    if (cur || stack.length === 1) fail(`unexpected "}"`, file, tk.line);
    stack.pop();
  }
  if (cur) fail(`unexpected end of file, expecting ";" or "}"`, file, last);
  if (stack.length > 1) fail(`unexpected end of file, expecting "}"`, file, last);
  return root.block;
}

function globFiles(files, pattern) {
  const p = pattern.startsWith("/") ? pattern : `/etc/nginx/${pattern}`;
  if (!p.includes("*") && !p.includes("?")) return files[p] !== undefined ? [p] : null;
  const dir = p.slice(0, p.lastIndexOf("/") + 1);
  const re = new RegExp(`^${p.slice(dir.length).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]")}$`);
  return Object.keys(files)
    .filter((f) => f.startsWith(dir) && !f.slice(dir.length).includes("/") && re.test(f.slice(dir.length)))
    .sort();
}

function hostPort(s) {
  const m = /^(?:(\[[^\]]+\]|[^:/]+))(?::(\d+))?$/.exec(s);
  return m ? { host: m[1], port: m[2] ? Number(m[2]) : 80 } : null;
}

// Checks the whole config. files maps path -> text; resolve(host) says whether a
// name resolves. Returns { ok, error, model, files: [paths read] }.
export function checkConfig(files, resolve, main = "/etc/nginx/nginx.conf") {
  const model = { upstreams: {}, servers: [], refs: [] };
  const read = [];
  const load = (path, file, line) => {
    const list = globFiles(files, path);
    if (list === null) fail(`open() "${path.startsWith("/") ? path : "/etc/nginx/" + path}" failed (2: No such file or directory)`, file, line);
    return list;
  };
  const walk = (nodes, ctx, scope) => {
    for (const d of nodes) {
      const { name, args, file, line } = d;
      if (ctx === "map" || ctx === "types") continue;
      if (!KNOWN.has(name)) fail(`unknown directive "${name}"`, file, line);
      if (ONE_ARG.has(name) && args.length !== 1) fail(`invalid number of arguments in "${name}" directive`, file, line);
      if (TIME_ARG.has(name) && !TIME.test(args[0])) fail(`"${name}" directive invalid value`, file, line);
      if (ON_OFF.has(name) && !/^(on|off)$/.test(args[0])) fail(`invalid value "${args[0]}" in "${name}" directive, it must be "on" or "off"`, file, line);
      if (name === "proxy_set_header" && args.length !== 2) fail(`invalid number of arguments in "proxy_set_header" directive`, file, line);
      if (name === "include") {
        for (const f of load(args[0], file, line)) {
          read.push(f);
          walk(parse(files[f], f), ctx, scope);
        }
        continue;
      }
      if (name === "upstream") {
        if (ctx !== "http") fail(`"upstream" directive is not allowed here`, file, line);
        if (!d.block || args.length !== 1) fail(`invalid number of arguments in "upstream" directive`, file, line);
        if (model.upstreams[args[0]]) fail(`duplicate upstream "${args[0]}"`, file, line);
        const ups = (model.upstreams[args[0]] = []);
        walk(d.block, "upstream", { ...scope, ups });
        if (!ups.length) fail(`no servers are inside upstream`, file, line);
        continue;
      }
      if (name === "server" && ctx === "upstream") {
        if (d.block || !args.length) fail(`invalid number of arguments in "server" directive`, file, line);
        const hp = hostPort(args[0]);
        if (!hp) fail(`invalid host in upstream "${args[0]}"`, file, line);
        const srv = { addr: args[0], host: hp.host, port: hp.port, weight: 1, down: false, backup: false, maxFails: 1, failTimeout: 10 };
        for (const p of args.slice(1)) {
          if (!SERVER_PARAM.test(p)) fail(`invalid parameter "${p}"`, file, line);
          if (p.startsWith("weight=")) srv.weight = Math.max(1, Number(p.slice(7)));
          if (p === "down") srv.down = true;
          if (p === "backup") srv.backup = true;
          if (p.startsWith("max_fails=")) srv.maxFails = Number(p.slice(10));
          if (p.startsWith("fail_timeout=")) srv.failTimeout = Number(p.slice(13).replace(/[a-z]+$/, "")) * (p.endsWith("ms") ? 0.001 : p.endsWith("m") ? 60 : p.endsWith("h") ? 3600 : 1);
        }
        if (!resolve(hp.host)) fail(`host not found in upstream "${args[0]}"`, file, line);
        scope.ups.push(srv);
        continue;
      }
      if (ctx === "upstream" && !["keepalive", "least_conn", "ip_hash", "hash", "zone", "random", "keepalive_timeout", "keepalive_requests", "keepalive_time"].includes(name)) {
        fail(`"${name}" directive is not allowed here`, file, line);
      }
      if (name === "server") {
        if (ctx !== "http" || !d.block) fail(`"server" directive is not allowed here`, file, line);
        const srv = { listen: [], ssl: false, names: [], locations: [], ret: null, next: scope.next };
        model.servers.push(srv);
        walk(d.block, "server", { ...scope, srv });
        continue;
      }
      if (name === "location") {
        if (!d.block || !args.length || args.length > 2) fail(`invalid number of arguments in "location" directive`, file, line);
        if (ctx !== "server" && ctx !== "location") fail(`"location" directive is not allowed here`, file, line);
        const [mod, path] = args.length === 2 ? args : ["", args[0]];
        if (scope.srv.locations.some((l) => l.mod === mod && l.path === path)) fail(`duplicate location "${path}"`, file, line);
        const loc = { mod, path, proxyPass: null, next: null, ret: null };
        scope.srv.locations.push(loc);
        walk(d.block, "location", { ...scope, loc });
        if (loc.next === null) loc.next = scope.srv.next ?? scope.next ?? ["error", "timeout"];
        continue;
      }
      if (d.block) {
        const inner = { events: "events", http: "http", map: "map", types: "types", if: ctx }[name];
        if (!inner) fail(`"${name}" directive is not allowed here`, file, line);
        walk(d.block, inner, scope);
        continue;
      }
      if (name === "listen") {
        if (ctx !== "server" || !args.length) fail(`invalid number of arguments in "listen" directive`, file, line);
        const port = Number(/(\d+)$/.exec(args[0])?.[1]);
        if (!port) fail(`invalid port in "${args[0]}" of the "listen" directive`, file, line);
        scope.srv.listen.push(port);
        if (args.includes("ssl")) scope.srv.ssl = true;
      } else if (name === "server_name") scope.srv.names.push(...args);
      else if (name === "access_log") {
        if (ctx === "location") scope.loc.log = args[0] !== "off";
      }
      else if (name === "return") {
        if (!args.length || args.length > 2 || (!/^\d{3}$/.test(args[0]) && args.length === 2)) fail(`invalid return code "${args[0]}"`, file, line);
        const r = /^\d{3}$/.test(args[0]) ? { code: Number(args[0]), text: args[1] ?? "" } : { code: 302, text: args[0] };
        if (ctx === "location") scope.loc.ret = r;
        else if (ctx === "server") scope.srv.ret = r;
      } else if (name === "proxy_pass") {
        if (ctx !== "location") fail(`"proxy_pass" directive is not allowed here`, file, line);
        const m = /^(https?):\/\/([^/]+)(\/.*)?$/.exec(args[0]);
        if (!m) fail(`invalid URL prefix in "${args[0]}"`, file, line);
        scope.loc.proxyPass = { scheme: m[1], target: m[2] };
        model.refs.push({ target: m[2], file, line });
      } else if (name === "proxy_connect_timeout") {
        const v = Number(/^\d+/.exec(args[0])[0]) * { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 }[/[a-z]+$/.exec(args[0])?.[0] ?? "s"];
        (ctx === "location" ? scope.loc : ctx === "server" ? scope.srv : model).connectTimeout = v;
      } else if (name === "proxy_next_upstream") {
        if (!args.length || args.some((a) => !NEXT_UP.has(a)) || (args.includes("off") && args.length > 1)) {
          fail(`invalid value "${args.find((a) => !NEXT_UP.has(a)) ?? args[0] ?? ""}"`, file, line);
        }
        if (ctx === "location") scope.loc.next = args;
        else if (ctx === "server") scope.srv.next = args;
        else scope.next = args;
      }
    }
  };
  try {
    read.push(main);
    walk(parse(files[main] ?? "", main), "main", { next: null });
    for (const r of model.refs) {
      const hp = hostPort(r.target);
      if (!model.upstreams[r.target] && !(hp && resolve(hp.host))) fail(`host not found in upstream "${r.target}"`, r.file, r.line);
    }
    for (const s of model.servers) for (const l of s.locations) l.connectTimeout ??= s.connectTimeout ?? model.connectTimeout ?? 60;
    return { ok: true, model, read };
  } catch (e) {
    if (e instanceof ConfError) return { ok: false, error: e.message, read };
    throw e;
  }
}

// Picks the location a request path hits on a given listen port.
export function route(model, port, path) {
  const srv = model.servers.find((s) => s.listen.includes(port));
  if (!srv) return null;
  if (srv.ret) return { srv, ret: srv.ret };
  const p = path.split("?")[0];
  const exact = srv.locations.find((l) => l.mod === "=" && l.path === p);
  if (exact) return { srv, loc: exact };
  let best = null;
  for (const l of srv.locations) {
    if (l.mod === "" && p.startsWith(l.path) && (!best || l.path.length > best.path.length)) best = l;
  }
  return best ? { srv, loc: best } : { srv, ret: { code: 404, text: "" } };
}
