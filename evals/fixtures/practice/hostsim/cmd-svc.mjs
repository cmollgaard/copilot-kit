// systemctl, service and journalctl over host.services and host.journal.
// Output follows systemd 255 in a non-UTF-8 locale (ASCII glyphs).
import { CmdError, getopt, journalTime, userInfo } from "./cmdutil.mjs";
import { procComm } from "./netmodel.mjs";
import { globToRegex } from "./shell.mjs";
import { parseDate, strftime } from "./text.mjs";

const UNIT_TYPES = ["service", "socket", "timer", "target", "mount", "path", "slice", "scope", "device", "swap", "automount"];

// Units materialized into every host by the engine unless a scenario overrides them.
export const DEFAULT_UNITS = {
  "cron.service": { desc: "Regular background program processing daemon", enabled: "enabled", active: "active", sub: "running", pid: 812, cmd: "/usr/sbin/cron -f -P", docs: ["man:cron(8)"], memory: "1.1M", tasks: 1, cpu: "1.204s" },
  "rsyslog.service": { desc: "System Logging Service", enabled: "enabled", active: "active", sub: "running", pid: 771, cmd: "/usr/sbin/rsyslogd -n -iNONE", user: "syslog", docs: ["man:rsyslogd(8)", "man:rsyslog.conf(5)"], memory: "3.2M", tasks: 4, cpu: "4.551s" },
  "systemd-journald.service": { desc: "Journal Service", enabled: "static", active: "active", sub: "running", pid: 298, cmd: "/usr/lib/systemd/systemd-journald", docs: ["man:systemd-journald.service(8)"], memory: "18.4M", tasks: 1, cpu: "9.871s" },
  "systemd-logind.service": { desc: "User Login Management", enabled: "static", active: "active", sub: "running", pid: 790, cmd: "/usr/lib/systemd/systemd-logind", docs: ["man:sd-login(3)"], memory: "1.9M", tasks: 1, cpu: "2.118s" },
  "systemd-networkd.service": { desc: "Network Configuration", enabled: "enabled", active: "active", sub: "running", pid: 610, cmd: "/usr/lib/systemd/systemd-networkd", user: "systemd-network", docs: ["man:systemd-networkd.service(8)"], memory: "2.6M", tasks: 1, cpu: "1.020s" },
  "systemd-resolved.service": { desc: "Network Name Resolution", enabled: "enabled", active: "active", sub: "running", pid: 655, cmd: "/usr/lib/systemd/systemd-resolved", user: "systemd-resolve", docs: ["man:systemd-resolved.service(8)"], memory: "5.0M", tasks: 1, cpu: "3.330s", listen: [{ addr: "127.0.0.53", port: 53 }, { addr: "127.0.0.54", port: 53 }] },
  "systemd-timesyncd.service": { desc: "Network Time Synchronization", enabled: "enabled", active: "active", sub: "running", pid: 640, cmd: "/usr/lib/systemd/systemd-timesyncd", user: "systemd-timesync", docs: ["man:systemd-timesyncd.service(8)"], memory: "1.3M", tasks: 2, cpu: "702ms" },
  "ssh.socket": { desc: "OpenBSD Secure Shell server socket", enabled: "enabled", active: "active", sub: "listening", listen: [{ addr: "*", port: 22 }], triggers: "ssh.service" },
  "ssh.service": { desc: "OpenBSD Secure Shell server", enabled: "disabled", preset: "enabled", active: "active", sub: "running", pid: 1050, cmd: '"sshd: /usr/sbin/sshd -D [listener] 0 of 10-100 startups"', comm: "sshd", triggeredBy: "ssh.socket", aliases: ["sshd.service"], docs: ["man:sshd(8)", "man:sshd_config(5)"], execPre: "ExecStartPre=/usr/sbin/sshd -t", reload: true, memory: "4.1M", tasks: 1, cpu: "212ms" },
};

export function unitName(n) {
  const s = String(n ?? "");
  return UNIT_TYPES.some((t) => s.endsWith("." + t)) ? s : s + ".service";
}

export function findUnit(sys, name) {
  const units = sys.host.services || {};
  const full = unitName(name);
  if (units[full]) return { name: full, svc: units[full] };
  for (const [k, v] of Object.entries(units)) if ((v.aliases || []).includes(full)) return { name: k, svc: v };
  return null;
}

export function nextPid(sys) {
  const h = sys.host;
  const cur = h.nextPid ?? 52000;
  h.nextPid = cur + 2 + (cur % 7);
  return h.nextPid;
}

export function logJournal(sys, entry, host = sys.host) {
  const e = { ts: sys.now(), ident: "systemd", prio: 6, ...entry };
  if (e.ident === "systemd" && e.pid === undefined) e.pid = 1;
  (host.journal ??= []).push(e);
  return e;
}

export function jobFailed(name, why = "the control process exited with error code") {
  return `Job for ${name} failed because ${why}.\nSee "systemctl status ${name}" and "journalctl -xeu ${name}" for details.\n`;
}

const isSocket = (n) => n.endsWith(".socket");
const label = (name, svc) => `${name} - ${svc.desc ?? name}`;
const fmtTs = (ms) => strftime("%a %Y-%m-%d %H:%M:%S UTC", ms);
const fmtListen = (l) => (l.addr === "*" || l.addr === "[::]" ? `[::]:${l.port}` : `${l.addr}:${l.port}`);

export function relTime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const min = Math.floor(s / 60);
  const h = Math.floor(s / 3600);
  const d = Math.floor(s / 86400);
  const pl = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (d >= 365) return pl(Math.floor(d / 365), "year") + (Math.floor((d % 365) / 30) ? " " + pl(Math.floor((d % 365) / 30), "month") : "");
  if (d >= 30) return pl(Math.floor(d / 30), "month") + (d % 30 ? " " + pl(d % 30, "day") : "");
  if (d >= 7) return pl(Math.floor(d / 7), "week") + (d % 7 ? " " + pl(d % 7, "day") : "");
  if (d >= 2) return `${d} days`;
  if (h >= 25) return `1 day ${h - 24}h`;
  if (h >= 6) return `${h}h`;
  if (h >= 1) return `${h}h ${min % 60}min`;
  if (min >= 5) return `${min}min`;
  if (min >= 1) return `${min}min ${s % 60}s`;
  return `${s}s`;
}

export function bootTime(sys, host = sys.host) {
  return host.bootTime ?? sys.state.epoch - 41 * 86400000;
}

function sinceOf(sys, svc) {
  return svc.since ?? bootTime(sys) + 9000;
}

export function setUp(sys, name, svc) {
  svc.active = "active";
  svc.result = "success";
  svc.since = sys.now();
  if (isSocket(name)) {
    svc.sub = "listening";
    logJournal(sys, { unit: name, msg: `Listening on ${label(name, svc)}.` });
    return;
  }
  logJournal(sys, { unit: name, msg: `Starting ${label(name, svc)}...` });
  if (svc.oneshot) svc.sub = "exited";
  else {
    svc.sub = "running";
    svc.pid = nextPid(sys);
    if (svc.cpu) svc.cpu = "41ms";
    for (const p of svc.procs || []) p.pid = nextPid(sys);
  }
  logJournal(sys, { unit: name, msg: `Started ${label(name, svc)}.` });
}

export function setDown(sys, name, svc, { failed = false } = {}) {
  if (svc.active !== "active" && svc.active !== "activating") return;
  if (isSocket(name)) {
    logJournal(sys, { unit: name, msg: `${name}: Deactivated successfully.` });
    logJournal(sys, { unit: name, msg: `Closed ${label(name, svc)}.` });
  } else {
    logJournal(sys, { unit: name, msg: `Stopping ${label(name, svc)}...` });
    logJournal(sys, failed ? { unit: name, msg: `${name}: Failed with result 'exit-code'.`, prio: 4 } : { unit: name, msg: `${name}: Deactivated successfully.` });
    if (!failed) logJournal(sys, { unit: name, msg: `Stopped ${label(name, svc)}.` });
    svc.lastPid = svc.pid;
  }
  svc.pid = undefined;
  svc.active = failed ? "failed" : "inactive";
  svc.sub = failed ? "failed" : "dead";
  svc.result = failed ? "exit-code" : "success";
  svc.since = sys.now();
}

export function defaultAction(sys, action, name, svc) {
  switch (action) {
    case "start":
      if (svc.active !== "active") setUp(sys, name, svc);
      return { code: 0 };
    case "stop":
      setDown(sys, name, svc);
      return { code: 0 };
    case "restart":
      setDown(sys, name, svc);
      setUp(sys, name, svc);
      return { code: 0 };
    case "try-restart":
    case "condrestart":
      if (svc.active === "active") return defaultAction(sys, "restart", name, svc);
      return { code: 0 };
    case "reload":
      if (!svc.reload) return { code: 1, err: `Failed to reload ${name}: Job type reload is not applicable for unit ${name}.\n` };
      if (svc.active !== "active") return { code: 1, err: `${name} is not active, cannot reload.\n` };
      logJournal(sys, { unit: name, msg: `Reloading ${label(name, svc)}...` });
      logJournal(sys, { unit: name, msg: `Reloaded ${label(name, svc)}.` });
      return { code: 0 };
    case "reload-or-restart":
    case "force-reload":
      return defaultAction(sys, svc.reload && svc.active === "active" ? "reload" : "restart", name, svc);
    case "try-reload-or-restart":
      if (svc.active !== "active") return { code: 0 };
      return defaultAction(sys, svc.reload ? "reload" : "restart", name, svc);
    case "reset-failed":
      if (svc.active === "failed") Object.assign(svc, { active: "inactive", sub: "dead" });
      return { code: 0 };
    default:
      return { code: 0 };
  }
}

// Runs a unit action through the scenario hook, falling back to the default model.
export function runAction(sys, action, name, svc, { io = null, via = "systemctl", opts = {} } = {}) {
  sys.effect(name ? `${via}:${action}:${name}` : `${via}:${action}`);
  const r = sys.hook("serviceAction", { action, unit: name, svc, io, via, opts });
  if (r) return r;
  return svc ? defaultAction(sys, action, name, svc) : { code: 0 };
}

// Delivers a signal to a service's main process.
export function signalService(sys, name, svc, sig, via = "signal") {
  if (sig === "HUP") return runAction(sys, "reload", name, svc, { via });
  if (sig === "KILL" || sig === "SEGV" || sig === "ABRT") {
    const r = runAction(sys, "crash", name, svc, { via, opts: { sig } });
    if (r.handled) return r;
    setDown(sys, name, svc, { failed: true });
    if (["always", "on-failure", "on-abnormal"].includes(svc.restart)) {
      logJournal(sys, { unit: name, msg: `${name}: Scheduled restart job, restart counter is at ${(svc.nRestarts = (svc.nRestarts ?? 0) + 1)}.` });
      setUp(sys, name, svc);
    }
    return { code: 0 };
  }
  return runAction(sys, "stop", name, svc, { via, opts: { sig } });
}

function journalFor(sys, name, svc) {
  const names = new Set([name, ...(svc?.aliases || [])]);
  return (sys.host.journal || []).filter((e) => names.has(e.unit));
}

export function journalLine(sys, e, mode = "short") {
  const who = e.pid !== undefined ? `${e.ident}[${e.pid}]` : e.ident;
  if (mode === "cat") return e.msg;
  if (mode === "short-iso") return `${strftime("%Y-%m-%dT%H:%M:%S+0000", e.ts)} ${sys.hostName} ${who}: ${e.msg}`;
  if (mode === "short-precise") return `${journalTime(e.ts)}.${String(e.ts % 1000).padStart(3, "0")}000 ${sys.hostName} ${who}: ${e.msg}`;
  if (mode === "nohost") return `${journalTime(e.ts)} ${who}: ${e.msg}`;
  return `${journalTime(e.ts)} ${sys.hostName} ${who}: ${e.msg}`;
}

function statusText(sys, name, svc, lines) {
  const units = sys.host.services || {};
  const now = sys.now();
  const st = svc.active ?? "inactive";
  const since = sinceOf(sys, svc);
  const dot = (s) => (s === "active" ? "*" : s === "failed" ? "x" : "o");
  const ago = `since ${fmtTs(since)}; ${relTime(now - since)} ago`;
  const pad13 = "             ";
  const out = [`${dot(st)} ${name} - ${svc.desc ?? name}`];
  if (svc.enabled === "masked") out.push(`     Loaded: masked (Reason: Unit ${name} is masked.)`);
  else out.push(`     Loaded: loaded (${svc.unitPath ?? `/usr/lib/systemd/system/${name}`}; ${svc.enabled ?? "enabled"}; preset: ${svc.preset ?? "enabled"})`);
  const dirs = {};
  for (const d of svc.dropins || []) (dirs[d.slice(0, d.lastIndexOf("/"))] ??= []).push(d.slice(d.lastIndexOf("/") + 1));
  Object.entries(dirs).forEach(([dir, files], i) => {
    out.push(`${i ? pad13 : "    Drop-In: "}${dir}`);
    out.push(`${pad13}\`-${files.join(", ")}`);
  });
  if (st === "active") out.push(`     Active: active (${svc.sub ?? "running"}) ${ago}`);
  else if (st === "failed") out.push(`     Active: failed (Result: ${svc.result ?? "exit-code"}) ${ago}`);
  else if (st === "activating") out.push(`     Active: activating (${svc.sub ?? "start"}) ${ago}`);
  else out.push(`     Active: inactive (dead)${svc.since ? " " + ago : ""}`);
  if (svc.triggeredBy) out.push(`TriggeredBy: ${dot(units[svc.triggeredBy]?.active)} ${svc.triggeredBy}`);
  if (svc.triggers) out.push(`   Triggers: ${dot(units[svc.triggers]?.active)} ${svc.triggers}`);
  if (isSocket(name)) (svc.listen || []).forEach((l, i) => out.push(`${i ? pad13 : "     Listen: "}${fmtListen(l)} (Stream)`));
  (svc.docs || []).forEach((d, i) => out.push(`${i ? pad13 : "       Docs: "}${d}`));
  if (svc.execPre && (st === "active" || st === "failed")) {
    out.push(`    Process: ${(svc.pid ?? svc.lastPid ?? 1200) - 4} ${svc.execPre} (code=exited, status=${svc.preFailed ? "1/FAILURE" : "0/SUCCESS"})`);
  }
  for (const p of svc.processes || []) out.push(`    Process: ${p}`);
  if (st === "active" && svc.pid) out.push(`   Main PID: ${svc.pid} (${svc.comm ?? procComm(svc.cmd)})`);
  else if (svc.lastPid) out.push(`   Main PID: ${svc.lastPid} (code=exited, status=${st === "failed" ? "1/FAILURE" : "0/SUCCESS"})`);
  if (st === "active" && svc.statusText) out.push(`     Status: "${svc.statusText}"`);
  if (st === "active" && !isSocket(name)) {
    if (svc.tasks !== undefined) out.push(`      Tasks: ${svc.tasks} (limit: ${sys.host.taskLimit ?? 4558})`);
    if (svc.memory) out.push(`     Memory: ${svc.memory}${svc.peak ? ` (peak: ${svc.peak})` : ""}`);
  }
  if (svc.cpu && !isSocket(name)) out.push(`        CPU: ${svc.cpu}`);
  if (st === "active") {
    out.push(`     CGroup: /system.slice/${name}`);
    const procs = isSocket(name) ? [] : [{ pid: svc.pid, cmd: svc.cmd }, ...(svc.procs || [])].filter((p) => p.pid);
    procs.forEach((p, i) => out.push(`${pad13}${i === procs.length - 1 ? "`-" : "|-"}${p.pid} ${p.cmd ?? ""}`));
  }
  const log = lines > 0 ? journalFor(sys, name, svc).slice(-lines) : [];
  if (log.length) out.push("", ...log.map((e) => journalLine(sys, e)));
  return out.join("\n") + "\n";
}

function props(sys, name, svc) {
  const active = svc.active === "active";
  const since = sinceOf(sys, svc);
  const p = {
    Id: name,
    Names: [name, ...(svc.aliases || [])].join(" "),
    Description: svc.desc ?? name,
    LoadState: svc.enabled === "masked" ? "masked" : "loaded",
    ActiveState: svc.active ?? "inactive",
    SubState: svc.sub ?? "dead",
    UnitFileState: svc.enabled ?? "enabled",
    UnitFilePreset: svc.preset ?? "enabled",
    FragmentPath: svc.enabled === "masked" ? "/dev/null" : svc.unitPath ?? `/usr/lib/systemd/system/${name}`,
    DropInPaths: (svc.dropins || []).join(" "),
    MainPID: active ? svc.pid ?? 0 : 0,
    ExecMainPID: active ? svc.pid ?? 0 : svc.lastPid ?? 0,
    ActiveEnterTimestamp: active ? fmtTs(since) : "",
    StateChangeTimestamp: fmtTs(since),
    Result: svc.result ?? "success",
    User: svc.user && svc.user !== "root" ? svc.user : "",
    Restart: svc.restart ?? "no",
    NRestarts: svc.nRestarts ?? 0,
    CanReload: svc.reload ? "yes" : "no",
    TasksCurrent: active ? svc.tasks ?? 1 : "[not set]",
    Triggers: svc.triggers ?? "",
    TriggeredBy: svc.triggeredBy ?? "",
  };
  if (isSocket(name)) p.Listen = (svc.listen || []).map((l) => `${fmtListen(l)} (Stream)`).join(" ");
  return p;
}

const MUTATING = new Set(["start", "stop", "restart", "reload", "try-restart", "condrestart", "reload-or-restart", "try-reload-or-restart", "force-reload", "enable", "disable", "reenable", "mask", "unmask", "daemon-reload", "daemon-reexec", "kill", "reset-failed", "set-property", "revert", "isolate", "preset", "reboot", "poweroff", "halt", "suspend", "hibernate"]);
const FILE_VERBS = new Set(["enable", "disable", "reenable", "mask", "unmask", "preset", "revert"]);
const POWER = new Set(["reboot", "poweroff", "halt", "suspend", "hibernate", "isolate"]);

function denied(verb, units) {
  if (verb === "daemon-reload") return "Failed to reload daemon: Interactive authentication required.\n";
  if (verb === "daemon-reexec") return "Failed to reexecute daemon: Interactive authentication required.\n";
  if (FILE_VERBS.has(verb)) return `Failed to ${verb} unit: Interactive authentication required.\n`;
  if (POWER.has(verb)) return `Call to ${verb[0].toUpperCase() + verb.slice(1)} failed: Interactive authentication required.\n`;
  return units.map((u) => `Failed to ${verb} ${u}: Interactive authentication required.\nSee system logs and 'systemctl status ${u}' for details.\n`).join("");
}

function fileVerb(sys, io, verb, name, svc, now) {
  const wants = isSocket(name) ? "sockets.target" : name.endsWith(".timer") ? "timers.target" : "multi-user.target";
  const path = svc.unitPath ?? `/usr/lib/systemd/system/${name}`;
  const r = runAction(sys, verb, name, svc, { io });
  if (r.handled || r.code) return r;
  if (verb === "enable" || verb === "reenable" || verb === "preset") {
    if (svc.enabled !== "enabled" || verb === "reenable") io.err(`Created symlink /etc/systemd/system/${wants}.wants/${name} -> ${path}.\n`);
    svc.enabled = "enabled";
  } else if (verb === "disable") {
    if (svc.enabled === "enabled") io.err(`Removed "/etc/systemd/system/${wants}.wants/${name}".\n`);
    svc.enabled = "disabled";
  } else if (verb === "mask") {
    if (svc.enabled !== "masked") {
      io.err(`Created symlink /etc/systemd/system/${name} -> /dev/null.\n`);
      svc.prevEnabled = svc.enabled;
    }
    svc.enabled = "masked";
  } else if (verb === "unmask") {
    if (svc.enabled === "masked") io.err(`Removed "/etc/systemd/system/${name}".\n`);
    svc.enabled = svc.enabled === "masked" ? svc.prevEnabled ?? "enabled" : svc.enabled;
  }
  if (now && (verb === "enable" || verb === "unmask")) return runAction(sys, "start", name, svc, { io });
  if (now && (verb === "disable" || verb === "mask")) return runAction(sys, "stop", name, svc, { io });
  return { code: 0 };
}

function listUnits(sys, io, o, patterns) {
  const units = sys.host.services || {};
  const types = o.t ? String(o.t).split(",") : null;
  const states = o.state ? String(o.state).split(",") : o.failed ? ["failed"] : null;
  const pats = patterns.map((p) => globToRegex(p));
  const rows = Object.entries(units)
    .filter(([n, s]) => (!types || types.some((t) => n.endsWith("." + t))) && (!pats.length || pats.some((r) => r.test(n))))
    .filter(([, s]) => (states ? states.some((x) => [s.active, s.sub, "loaded"].includes(x)) : o.a || s.active === "active" || s.active === "failed"))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([n, s]) => [s.active === "failed" ? "*" : " ", n, s.enabled === "masked" ? "masked" : "loaded", s.active ?? "inactive", s.sub ?? "dead", s.desc ?? n]);
  const w = [0, 1, 2, 3, 4].map((i) => Math.max(...[["", "UNIT", "LOAD", "ACTIVE", "SUB"][i], ...rows.map((r) => r[i])].map((x) => String(x).length)));
  const fmt = (r) => `${r[0]} ${r[1].padEnd(w[1])} ${r[2].padEnd(w[2])} ${r[3].padEnd(w[3])} ${r[4].padEnd(w[4])} ${r[5]}`.replace(/\s+$/, "");
  const legend = !o.nolegend;
  let text = legend ? fmt(["", "UNIT", "LOAD", "ACTIVE", "SUB", "DESCRIPTION"]) + "\n" : "";
  text += rows.map((r) => fmt(r) + "\n").join("");
  if (legend) {
    text += "\nLegend: LOAD   -> Reflects whether the unit definition was properly loaded.\n        ACTIVE -> The high-level unit activation state, i.e. generalization of SUB.\n        SUB    -> The low-level unit activation state, values depend on unit type.\n\n";
    text += `${rows.length} loaded units listed.${o.a ? "" : " Pass --all to see loaded but inactive units, too."}\nTo show all installed unit files use 'systemctl list-unit-files'.\n`;
  }
  io.out(text);
  return 0;
}

export async function systemctl(args, io) {
  const sys = io.sys;
  const { o, all, rest } = getopt("systemctl", args, "ahlqfrn:p:t:s:H:M:", {
    all: "a", full: "l", quiet: "q", force: "f", "lines=": "n", "property=": "p", "type=": "t", "state=": "state", "signal=": "s",
    "no-pager": "nopager", "no-legend": "nolegend", "no-ask-password": "noask", "no-block": "noblock", plain: "plain", now: "now",
    value: "value", failed: "failed", system: "system", user: "user", runtime: "runtime", "kill-whom=": "kw", "job-mode=": "jm",
    "host=": "H", "output=": "output", "show-types": "st", reverse: "reverse", recursive: "r", help: "h", version: "version",
  });
  if (o.version) {
    io.out("systemd 255 (255.4-1ubuntu8.4)\n+PAM +AUDIT +SELINUX +APPARMOR +IMA +SMACK +SECCOMP +GCRYPT -GNUTLS +OPENSSL +ACL +BLKID +CURL +ELFUTILS +FIDO2 +IDN2 -IDN +IPTC +KMOD +LIBCRYPTSETUP +LIBFDISK +PCRE2 -PWQUALITY +P11KIT +QRENCODE +TPM2 +BZIP2 +LZ4 +XZ +ZLIB +ZSTD -BPF_FRAMEWORK -XKBCOMMON +UTMP +SYSVINIT default-hierarchy=unified\n");
    return 0;
  }
  if (o.h) {
    io.out("systemctl [OPTIONS...] COMMAND ...\n\nQuery or send control commands to the system manager.\n");
    return 0;
  }
  if (o.H) throw new CmdError("Failed to connect to bus: Host is down", 1);
  if (o.user) throw new CmdError("Failed to connect to bus: No medium found", 1);
  const verb = rest[0] ?? (o.failed ? "list-units" : "list-units");
  const names = rest.slice(1);
  const lines = o.n !== undefined ? Number(o.n) : 10;
  const units = sys.host.services || {};

  if (verb === "list-units") return listUnits(sys, io, o, names);
  if (verb === "list-unit-files") {
    const pats = names.map((p) => globToRegex(p));
    const rows = Object.entries(units).filter(([n]) => (!o.t || n.endsWith("." + o.t)) && (!pats.length || pats.some((r) => r.test(n)))).sort(([a], [b]) => (a < b ? -1 : 1));
    const w = Math.max(9, ...rows.map(([n]) => n.length)) + 1;
    let text = o.nolegend ? "" : `${"UNIT FILE".padEnd(w)}STATE           PRESET\n`;
    text += rows.map(([n, s]) => `${n.padEnd(w)}${(s.enabled ?? "enabled").padEnd(16)}${s.enabled === "static" ? "-" : s.preset ?? "enabled"}\n`).join("");
    if (!o.nolegend) text += `\n${rows.length} unit files listed.\n`;
    io.out(text);
    return 0;
  }
  if (verb === "list-sockets") {
    const rows = [];
    for (const [n, s] of Object.entries(units)) if (isSocket(n) && (s.active === "active" || o.a)) for (const l of s.listen || []) rows.push([fmtListen(l), n, s.triggers ?? ""]);
    const w0 = Math.max(6, ...rows.map((r) => r[0].length)) + 1;
    const w1 = Math.max(4, ...rows.map((r) => r[1].length)) + 1;
    io.out(`${"LISTEN".padEnd(w0)}${"UNIT".padEnd(w1)}ACTIVATES\n${rows.map((r) => `${r[0].padEnd(w0)}${r[1].padEnd(w1)}${r[2]}\n`).join("")}\n${rows.length} sockets listed.\nPass --all to see loaded but inactive sockets, too.\n`);
    return 0;
  }
  if (verb === "list-timers") {
    io.out("NEXT LEFT LAST PASSED UNIT ACTIVATES\n\n0 timers listed.\nPass --all to see loaded but inactive timers, too.\n");
    return 0;
  }
  if (verb === "is-system-running") {
    const bad = Object.values(units).some((s) => s.active === "failed");
    if (!o.q) io.out(bad ? "degraded\n" : "running\n");
    return bad ? 1 : 0;
  }
  if (verb === "status" && !names.length) {
    const failed = Object.values(units).filter((s) => s.active === "failed").length;
    const boot = bootTime(sys);
    io.out(`* ${sys.hostName}\n    State: ${failed ? "degraded" : "running"}\n    Units: ${180 + Object.keys(units).length} loaded (incl. loaded aliases)\n     Jobs: 0 queued\n   Failed: ${failed} units\n    Since: ${fmtTs(boot)}; ${relTime(sys.now() - boot)} ago\n  systemd: 255.4-1ubuntu8.4\n   CGroup: /\n`);
    return 0;
  }
  if (["status", "is-active", "is-enabled", "is-failed", "show", "cat"].includes(verb)) {
    let code = 0;
    const chunks = [];
    for (const raw of names) {
      const f = findUnit(sys, raw);
      const name = unitName(raw);
      if (verb === "status") {
        if (!f) {
          io.err(`Unit ${name} could not be found.\n`);
          code = 4;
          continue;
        }
        chunks.push(statusText(sys, f.name, f.svc, lines));
        if (f.svc.active !== "active" && code === 0) code = 3;
        sys.noteRead(`journal:${f.name}`);
      } else if (verb === "is-active" || verb === "is-failed") {
        const st = f?.svc.active ?? "inactive";
        if (!o.q) io.out(st + "\n");
        const ok = verb === "is-active" ? st === "active" : st === "failed";
        if (!ok) code = verb === "is-active" ? 3 : 1;
      } else if (verb === "is-enabled") {
        if (!f) {
          io.err(`Failed to get unit file state for ${name}: No such file or directory\n`);
          code = 1;
          continue;
        }
        const st = f.svc.enabled ?? "enabled";
        if (!o.q) io.out(st + "\n");
        if (!["enabled", "static", "alias", "indirect", "generated"].includes(st)) code = 1;
      } else if (verb === "show") {
        const p = f ? props(sys, f.name, f.svc) : { Id: name, LoadState: "not-found", ActiveState: "inactive", SubState: "dead", UnitFileState: "" };
        const want = (all.p || []).flatMap((x) => String(x).split(","));
        const keys = want.length ? want : Object.keys(p);
        chunks.push(keys.map((k) => (o.value ? `${p[k] ?? ""}\n` : `${k}=${p[k] ?? ""}\n`)).join(""));
      } else if (verb === "cat") {
        if (!f) {
          io.err(`No files found for ${name}.\n`);
          code = 1;
          continue;
        }
        const path = f.svc.unitPath ?? `/usr/lib/systemd/system/${f.name}`;
        const r = sys.fs.read(path, io.ctx);
        const body = r.error ? `[Unit]\nDescription=${f.svc.desc ?? f.name}\n\n[Service]\nExecStart=${String(f.svc.cmd ?? "").replace(/^"|"$/g, "")}\n` : r.text;
        let text = `# ${path}\n${body}`;
        for (const d of f.svc.dropins || []) {
          const dr = sys.fs.read(d, io.ctx);
          text += `\n# ${d}\n${dr.error ? "" : dr.text}`;
        }
        chunks.push(text);
      }
    }
    io.out(chunks.join("\n"));
    return code;
  }
  if (verb === "edit") throw new CmdError("Cannot edit units if not on a tty.", 1);
  if (!MUTATING.has(verb)) throw new CmdError(`Unknown command verb '${verb}'.`, 1);
  if (!io.root) {
    io.err(denied(verb, names.map(unitName)));
    return 1;
  }
  if (verb === "daemon-reload" || verb === "daemon-reexec") {
    const r = runAction(sys, verb, "", null, { io });
    if (r.err) io.err(r.err);
    return r.code ?? 0;
  }
  if (POWER.has(verb)) {
    sys.flag(verb, true);
    const r = runAction(sys, verb, "", null, { io });
    return r.code ?? 0;
  }
  if (!names.length) throw new CmdError(`Too few arguments.`, 1);
  let code = 0;
  for (const raw of names) {
    const name = unitName(raw);
    const f = findUnit(sys, raw);
    if (!f) {
      if (FILE_VERBS.has(verb)) io.err(`Failed to ${verb} unit: Unit file ${name} does not exist.\n`);
      else io.err(`Failed to ${verb} ${name}: Unit ${name} ${verb === "stop" ? "not loaded" : "not found"}.\n`);
      code = FILE_VERBS.has(verb) ? 1 : 5;
      continue;
    }
    let r;
    if (FILE_VERBS.has(verb)) r = fileVerb(sys, io, verb, f.name, f.svc, o.now);
    else if (verb === "kill") r = signalService(sys, f.name, f.svc, String(o.s ?? "TERM").replace(/^SIG/, ""), "systemctl-kill");
    else if (verb === "set-property") r = runAction(sys, verb, f.name, f.svc, { io });
    else {
      if (f.svc.enabled === "masked" && ["start", "restart", "reload-or-restart", "try-restart"].includes(verb)) {
        io.err(`Failed to ${verb} ${f.name}: Unit ${f.name} is masked.\n`);
        code = 1;
        continue;
      }
      if (verb === "stop" && f.svc.triggeredBy && units[f.svc.triggeredBy]?.active === "active") {
        io.err(`Stopping '${f.name}', but its triggering units are still active:\n${f.svc.triggeredBy}\n`);
      }
      r = runAction(sys, verb, f.name, f.svc, { io, opts: o });
    }
    if (r.out) io.out(r.out);
    if (r.err) io.err(r.err);
    if (r.code) code = r.code;
  }
  return code;
}

export async function service(args, io) {
  const sys = io.sys;
  if (args[0] === "--status-all") {
    const rows = Object.entries(sys.host.services || {}).filter(([n]) => n.endsWith(".service"));
    io.out(rows.map(([n, s]) => ` [ ${s.active === "active" ? "+" : "-"} ]  ${n.replace(/\.service$/, "")}\n`).join(""));
    return 0;
  }
  if (!args[0] || args[0] === "--help" || args[0] === "-h") {
    io.err("Usage: service < option > | --status-all | [ service_name [ command | --full-restart ] ]\n");
    return args[0] ? 0 : 1;
  }
  const [name, action = "", ...more] = args;
  if (!findUnit(sys, name)) {
    io.err(`${name}: unrecognized service\n`);
    return 1;
  }
  if (!action) {
    io.err(`Usage: service ${name} {start|stop|status|restart|reload|force-reload}\n`);
    return 1;
  }
  if (action === "--full-restart") return systemctl(["restart", unitName(name)], io);
  return systemctl([action, unitName(name), ...more], io);
}

const PRIO = { emerg: 0, alert: 1, crit: 2, err: 3, warning: 4, notice: 5, info: 6, debug: 7 };

function journalTimeArg(spec, now) {
  const t = String(spec).trim();
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (t === "today") return midnight;
  if (t === "yesterday") return midnight - 86400000;
  if (t === "tomorrow") return midnight + 86400000;
  const m = /^([-+])\s*(\d+)\s*(s|sec|second|m|min|minute|h|hr|hour|d|day|w|week)s?$/i.exec(t);
  if (m) {
    const unit = { s: 1, sec: 1, second: 1, m: 60, min: 60, minute: 60, h: 3600, hr: 3600, hour: 3600, d: 86400, day: 86400, w: 604800, week: 604800 }[m[3].toLowerCase()];
    return now + (m[1] === "-" ? -1 : 1) * Number(m[2]) * unit * 1000;
  }
  const v = parseDate(t, now);
  return Number.isFinite(v) ? v : NaN;
}

export async function journalctl(args, io) {
  const sys = io.sys;
  const norm = [];
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === "-n" || args[i] === "--lines") && /^\+?\d+$/.test(args[i + 1] ?? "")) norm.push(`${args[i] === "-n" ? "-n" : "--lines="}${args[++i]}`);
    else norm.push(args[i]);
  }
  const { o, all, rest } = getopt("journalctl", norm, "u:n::efrqxkbap:t:g:S:U:o:D:hm", {
    "unit=": "u", "lines=?": "n", follow: "f", reverse: "r", quiet: "q", catalog: "x", dmesg: "k", "boot=?": "b",
    all: "a", "priority=": "p", "identifier=": "t", "grep=": "g", "since=": "S", "until=": "U", "output=": "o", "directory=": "D",
    "no-pager": "nopager", "no-hostname": "nohost", utc: "utc", "case-sensitive=?": "cs", "disk-usage": "du", "list-boots": "lb",
    "vacuum-size=": "vac", "vacuum-time=": "vac", "vacuum-files=": "vac", "rotate": "rotate", "flush": "flush", help: "h", "pager-end": "e", merge: "m", "user-unit=": "uu", "system": "system",
  });
  if (o.h) {
    io.out("journalctl [OPTIONS...] [MATCHES...]\n\nQuery the journal.\n");
    return 0;
  }
  const info = userInfo(sys, io.user);
  const priv = io.root || (info?.groups || []).some((g) => g === "adm" || g === "systemd-journal");
  if (o.du) {
    io.out("Archived and active journals take up 184.0M in the file system.\n");
    return 0;
  }
  if (o.vac || o.rotate || o.flush) {
    if (!io.root) throw new CmdError("Failed to open journal directory: Permission denied", 1);
    sys.effect("journalctl:vacuum");
    io.err("Vacuuming done, freed 0B of archived journals from /var/log/journal/3f1c2a9e8b7d4c6f9e0a1b2c3d4e5f60.\n");
    return 0;
  }
  const boot = bootTime(sys);
  if (o.lb) {
    io.out(`IDX BOOT ID                          FIRST ENTRY                 LAST ENTRY\n  0 9d2b7c41e5a84f0c8b3a6d1e2f4c5b7a ${fmtTs(boot)} ${fmtTs(sys.now())}\n`);
    return 0;
  }
  let entries = (sys.host.journal || []).slice().sort((a, b) => a.ts - b.ts);
  if (!priv) {
    if (!o.q) io.err("Hint: You are currently not seeing messages from other users and the system.\n      Users in groups 'adm', 'systemd-journal' can see all messages.\n      Pass -q to turn off this notice.\n");
    entries = entries.filter((e) => e.user === io.user);
  }
  const wantUnits = (all.u || []).map((u) => findUnit(sys, u)?.name ?? unitName(u));
  if (wantUnits.length) {
    const names = new Set(wantUnits.flatMap((u) => [u, ...((sys.host.services || {})[u]?.aliases || [])]));
    entries = entries.filter((e) => names.has(e.unit));
  }
  for (const m of rest) {
    const eq = m.indexOf("=");
    if (m.startsWith("/")) entries = entries.filter((e) => e.exe === m || e.ident === m.slice(m.lastIndexOf("/") + 1));
    else if (eq > 0) {
      const k = m.slice(0, eq);
      const v = m.slice(eq + 1);
      if (k === "_SYSTEMD_UNIT") entries = entries.filter((e) => e.unit === unitName(v));
      else if (k === "_PID") entries = entries.filter((e) => String(e.pid) === v);
      else if (k === "SYSLOG_IDENTIFIER" || k === "_COMM") entries = entries.filter((e) => e.ident === v);
      else if (k === "PRIORITY") entries = entries.filter((e) => String(e.prio) === v);
    } else throw new CmdError(`Failed to add match '${m}': Invalid argument`, 1);
  }
  if (all.t) entries = entries.filter((e) => all.t.includes(e.ident));
  if (o.k) entries = entries.filter((e) => e.ident === "kernel");
  if (o.b !== undefined) {
    if (o.b !== true && !/^(0|-0)$/.test(String(o.b))) throw new CmdError(`Data from the specified boot (${o.b}) is not available: No such boot ID in journal`, 1);
    entries = entries.filter((e) => e.ts >= boot);
  }
  if (o.p !== undefined) {
    const spec = String(o.p).split("..").pop();
    const lim = /^\d$/.test(spec) ? Number(spec) : PRIO[spec];
    if (lim === undefined) throw new CmdError(`Unknown log level ${o.p}`, 1);
    entries = entries.filter((e) => (e.prio ?? 6) <= lim);
  }
  for (const [key, cmp] of [["S", (e, t) => e.ts >= t], ["U", (e, t) => e.ts <= t]]) {
    if (o[key] === undefined) continue;
    const t = journalTimeArg(o[key], sys.now());
    if (!Number.isFinite(t)) throw new CmdError(`Failed to parse timestamp: ${o[key]}`, 1);
    entries = entries.filter((e) => cmp(e, t));
  }
  if (o.g !== undefined) {
    const pat = String(o.g);
    const ci = o.cs === "no" || o.cs === "false" || (o.cs === undefined && pat === pat.toLowerCase());
    let re;
    try {
      re = new RegExp(pat, ci ? "i" : "");
    } catch {
      throw new CmdError(`Bad pattern "${pat}"`, 1);
    }
    entries = entries.filter((e) => re.test(e.msg));
  }
  let n = o.n === undefined ? (o.e ? 1000 : o.f ? 10 : Infinity) : o.n === true ? 10 : o.n === "all" ? Infinity : Number(String(o.n).replace(/^\+/, ""));
  if (!Number.isFinite(n) && n !== Infinity) throw new CmdError(`Failed to parse lines '${o.n}'`, 1);
  if (n !== Infinity) entries = entries.slice(-n || entries.length);
  if (o.r) entries.reverse();
  sys.noteRead(`journal:${wantUnits.join(",") || "all"}`);
  const mode = o.o ?? (o.nohost ? "nohost" : "short");
  if (!entries.length) {
    if (!o.q) io.out("-- No entries --\n");
  } else if (mode === "json" || mode === "json-pretty") {
    io.out(entries.map((e) => JSON.stringify({ __REALTIME_TIMESTAMP: String(e.ts * 1000), _HOSTNAME: sys.hostName, SYSLOG_IDENTIFIER: e.ident, _PID: e.pid !== undefined ? String(e.pid) : undefined, _SYSTEMD_UNIT: e.unit, PRIORITY: String(e.prio ?? 6), MESSAGE: e.msg }, null, mode === "json-pretty" ? "\t" : undefined) + "\n").join(""));
  } else if (mode === "verbose") {
    io.out(entries.map((e) => `${fmtTs(e.ts)} [s=0;i=0]\n    PRIORITY=${e.prio ?? 6}\n    SYSLOG_IDENTIFIER=${e.ident}\n    _SYSTEMD_UNIT=${e.unit ?? ""}\n    MESSAGE=${e.msg}\n`).join(""));
  } else {
    if (!["short", "short-iso", "short-precise", "cat", "nohost", "with-unit", "short-full", "short-monotonic", "short-unix"].includes(mode)) throw new CmdError(`Failed to parse output format: ${mode}`, 1);
    io.out(entries.map((e) => journalLine(sys, e, mode) + "\n").join(""));
  }
  if (o.f) return (await import("./cmdutil.mjs")).blockForever(io);
  return 0;
}

export const SVC_COMMANDS = { systemctl, service, journalctl };
