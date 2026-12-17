// chmod, chown and chgrp.
import { CmdError, getopt, userInfo, groupId, userByUid, groupByGid } from "./cmdutil.mjs";
import { explicitEntry, helpVersion, joinPath, lookup, modeStr, octal, q } from "./fsutil.mjs";

const UMASK = 0o022;
const WHO = { u: 0o4700, g: 0o2070, o: 0o1007 };

// Applies an octal or symbolic chmod spec to a mode. Returns the new mode or null.
export function applyMode(spec, current, isDir) {
  if (/^[0-7]{1,4}$/.test(spec)) {
    const v = parseInt(spec, 8);
    return spec.length < 4 && isDir ? v | (current & 0o6000) : v;
  }
  let mode = current & 0o7777;
  for (const clause of spec.split(",")) {
    const m = /^([ugoa]*)((?:[-+=](?:[rwxXst]*|[ugo]))+)$/.exec(clause);
    if (!m) return null;
    const whoStr = m[1].includes("a") ? "ugo" : m[1];
    const mask = whoStr ? [...new Set(whoStr)].reduce((acc, c) => acc | WHO[c], 0) : 0o7777;
    const honor = whoStr ? 0o7777 : ~UMASK & 0o7777;
    for (const op of m[2].match(/[-+=](?:[rwxXst]*|[ugo])/g)) {
      const sign = op[0];
      const perms = op.slice(1);
      let bits = 0;
      if (/^[ugo]$/.test(perms)) {
        const shift = { u: 6, g: 3, o: 0 }[perms];
        const p = (mode >> shift) & 7;
        bits = (p << 6) | (p << 3) | p;
      } else {
        for (const c of perms) {
          if (c === "r") bits |= 0o444;
          else if (c === "w") bits |= 0o222;
          else if (c === "x") bits |= 0o111;
          else if (c === "X") bits |= isDir || mode & 0o111 ? 0o111 : 0;
          else if (c === "s") bits |= 0o6000;
          else if (c === "t") bits |= 0o1000;
        }
      }
      bits &= mask & honor;
      if (sign === "+") mode |= bits;
      else if (sign === "-") mode &= ~bits;
      else mode = (mode & ~(mask & honor & (isDir ? 0o1777 : 0o7777))) | bits;
    }
  }
  return mode;
}

function walk(io, name, path, st, recursive, fn) {
  fn(name, path, st);
  if (!recursive || st.type !== "dir") return 0;
  const fs = io.sys.fs;
  const denied = fs.readError(path, io.ctx);
  if (denied) {
    io.err(`${io.name}: cannot read directory ${q(name)}: ${denied}\n`);
    return 1;
  }
  let status = 0;
  for (const child of fs.children(path)) {
    const cp = path === "/" ? `/${child}` : `${path}/${child}`;
    const cst = fs.stat(cp);
    if (cst) status |= walk(io, joinPath(name, child), cp, cst, recursive, fn);
  }
  return status;
}

export async function chmod(args, io) {
  const hv = helpVersion(io, args, "chmod", "[OPTION]... MODE[,MODE]... FILE...\n  or:  chmod [OPTION]... OCTAL-MODE FILE...\n  or:  chmod [OPTION]... --reference=RFILE FILE...", "Change the mode of each FILE to MODE.");
  if (hv !== null) return hv;
  const o = {};
  const operands = [];
  let mode;
  let done = false;
  for (const a of args) {
    if (done) operands.push(a);
    else if (a === "--") done = true;
    else if (a.startsWith("--")) {
      const [k, v] = a.slice(2).split(/=(.*)/s);
      const names = ["recursive", "verbose", "changes", "silent", "quiet", "reference", "preserve-root", "no-preserve-root", "dereference", "no-dereference"];
      const hit = names.filter((n) => n.startsWith(k));
      const key = hit.includes(k) ? k : hit.length === 1 ? hit[0] : null;
      if (!key) throw new CmdError(`chmod: ${hit.length ? "option '--" + k + "' is ambiguous" : "unrecognized option '--" + k + "'"}\nTry 'chmod --help' for more information.`);
      if (key === "reference") {
        if (v === undefined) throw new CmdError("chmod: option '--reference' requires an argument\nTry 'chmod --help' for more information.");
        o.reference = v;
      } else o[{ recursive: "R", verbose: "v", changes: "c", silent: "f", quiet: "f" }[key] ?? key] = true;
    } else if (/^-[Rvcf]+$/.test(a)) for (const c of a.slice(1)) o[c] = true;
    else if (mode === undefined && o.reference === undefined) mode = a;
    else operands.push(a);
  }
  if (mode === undefined && o.reference === undefined) throw new CmdError("chmod: missing operand\nTry 'chmod --help' for more information.");
  if (!operands.length) throw new CmdError(`chmod: missing operand after ${q(mode ?? o.reference)}\nTry 'chmod --help' for more information.`);
  let refMode = null;
  if (o.reference !== undefined) {
    const r = lookup(io, o.reference);
    if (r.error) throw new CmdError(`chmod: failed to get attributes of ${q(o.reference)}: ${r.error}`);
    refMode = r.st.mode;
  } else if (applyMode(mode, 0o644, false) === null) throw new CmdError(`chmod: invalid mode: ${q(mode)}\nTry 'chmod --help' for more information.`);
  const fs = io.sys.fs;
  let status = 0;
  for (const name of operands) {
    const r = lookup(io, name);
    if (r.error) {
      if (!o.f) io.err(`chmod: cannot access ${q(name)}: ${r.error}\n`);
      status = 1;
      continue;
    }
    status |= walk(io, name, r.path, r.st, o.R, (n, path, st) => {
      const old = st.mode & 0o7777;
      const next = refMode ?? applyMode(mode, old, st.type === "dir");
      const desc = (m) => `${octal(m)} (${modeStr({ ...st, mode: m }).slice(1)})`;
      if (!io.root && st.owner !== io.user) {
        if (!o.f) io.err(`chmod: changing permissions of ${q(n)}: Operation not permitted\n`);
        if (o.v) io.out(`failed to change mode of ${q(n)} from ${desc(old)} to ${desc(next)}\n`);
        status = 1;
        return;
      }
      if (next !== old) {
        explicitEntry(fs, path).p = next;
        fs.changed();
        io.sys.effect(`chmod:${path}:${octal(next)}`);
        if (o.v || o.c) io.out(`mode of ${q(n)} changed from ${desc(old)} to ${desc(next)}\n`);
      } else if (o.v) io.out(`mode of ${q(n)} retained as ${desc(old)}\n`);
    });
  }
  return status;
}

function resolveUser(io, s) {
  if (userInfo(io.sys, s)) return s;
  if (/^\d+$/.test(s)) return userByUid(io.sys, s) ?? s;
  return null;
}

function resolveGroup(io, s) {
  if (groupId(io.sys, s) !== undefined) return s;
  if (/^\d+$/.test(s)) return groupByGid(io.sys, s) ?? s;
  return null;
}

function parseSpec(io, spec) {
  let user = null;
  let group = null;
  let sep = spec.indexOf(":");
  if (sep < 0 && spec.includes(".") && !userInfo(io.sys, spec)) sep = spec.indexOf(".");
  const u = sep < 0 ? spec : spec.slice(0, sep);
  const g = sep < 0 ? "" : spec.slice(sep + 1);
  if (u) {
    user = resolveUser(io, u);
    if (!user) throw new CmdError(`${io.name}: invalid user: ${q(spec)}`);
  }
  if (g) {
    group = resolveGroup(io, g);
    if (!group) throw new CmdError(`${io.name}: invalid group: ${q(spec)}`);
  } else if (sep >= 0 && u) group = userInfo(io.sys, user)?.gid ?? user;
  if (!u && !g && sep < 0) throw new CmdError(`${io.name}: invalid spec: ${q(spec)}`);
  return { user, group };
}

function changeOwner(io, operands, o, user, group) {
  const fs = io.sys.fs;
  const groups = userInfo(io.sys, io.user)?.groups ?? [];
  const groupOnly = !user;
  let status = 0;
  for (const name of operands) {
    const r = lookup(io, name);
    if (r.error) {
      if (!o.f) io.err(`${io.name}: cannot access ${q(name)}: ${r.error}\n`);
      status = 1;
      continue;
    }
    status |= walk(io, name, r.path, r.st, o.R, (n, path, st) => {
      const nu = user ?? st.owner;
      const ng = group ?? st.group;
      const show = (u, g) => (user && group ? `${u}:${g}` : user ? u : g);
      const before = show(st.owner, st.group);
      const after = show(nu, ng);
      if (o.from) {
        const [fu, fg] = o.from.split(":");
        if ((fu && fu !== st.owner) || (fg && fg !== st.group)) return;
      }
      const allowed = io.root || (st.owner === io.user && nu === io.user && (ng === st.group || groups.includes(ng)));
      if (!allowed) {
        if (!o.f) io.err(`${io.name}: changing ${groupOnly ? "group" : "ownership"} of ${q(n)}: Operation not permitted\n`);
        if (o.v) io.out(`failed to change ${groupOnly ? "group" : "ownership"} of ${q(n)} from ${before} to ${after}\n`);
        status = 1;
        return;
      }
      if (nu !== st.owner || ng !== st.group) {
        const e = explicitEntry(fs, path);
        e.o = nu;
        e.g = ng;
        fs.changed();
        io.sys.effect(`chown:${path}:${nu}:${ng}`);
        if (o.v || o.c) io.out(`changed ${groupOnly ? "group" : "ownership"} of ${q(n)} from ${before} to ${after}\n`);
      } else if (o.v) io.out(`${groupOnly ? "group" : "ownership"} of ${q(n)} retained as ${after}\n`);
    });
  }
  return status;
}

const OWN_LONG = {
  recursive: "R", verbose: "v", changes: "c", silent: "f", quiet: "f", "reference=": "reference", "from=": "from",
  dereference: "deref", "no-dereference": "h", "preserve-root": "pr", "no-preserve-root": "npr",
};

export async function chown(args, io) {
  const hv = helpVersion(io, args, "chown", "[OPTION]... [OWNER][:[GROUP]] FILE...\n  or:  chown [OPTION]... --reference=RFILE FILE...", "Change the owner and/or group of each FILE to OWNER and/or GROUP.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("chown", args, "RvcfhHLP", OWN_LONG);
  let user;
  let group;
  let operands = rest;
  if (o.reference !== undefined) {
    const r = lookup(io, o.reference);
    if (r.error) throw new CmdError(`chown: failed to get attributes of ${q(o.reference)}: ${r.error}`);
    user = r.st.owner;
    group = r.st.group;
  } else {
    if (!rest.length) throw new CmdError("chown: missing operand\nTry 'chown --help' for more information.");
    ({ user, group } = parseSpec(io, rest[0]));
    operands = rest.slice(1);
  }
  if (!operands.length) throw new CmdError(`chown: missing operand after ${q(rest[0] ?? o.reference)}\nTry 'chown --help' for more information.`);
  return changeOwner(io, operands, o, user, group);
}

export async function chgrp(args, io) {
  const hv = helpVersion(io, args, "chgrp", "[OPTION]... GROUP FILE...\n  or:  chgrp [OPTION]... --reference=RFILE FILE...", "Change the group of each FILE to GROUP.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("chgrp", args, "RvcfhHLP", OWN_LONG);
  let group;
  let operands = rest;
  if (o.reference !== undefined) {
    const r = lookup(io, o.reference);
    if (r.error) throw new CmdError(`chgrp: failed to get attributes of ${q(o.reference)}: ${r.error}`);
    group = r.st.group;
  } else {
    if (!rest.length) throw new CmdError("chgrp: missing operand\nTry 'chgrp --help' for more information.");
    group = resolveGroup(io, rest[0]);
    if (!group) throw new CmdError(`chgrp: invalid group: ${q(rest[0])}`);
    operands = rest.slice(1);
  }
  if (!operands.length) throw new CmdError(`chgrp: missing operand after ${q(rest[0] ?? o.reference)}\nTry 'chgrp --help' for more information.`);
  return changeOwner(io, operands, o, null, group);
}

export const PERM_COMMANDS = { chmod, chown, chgrp };
