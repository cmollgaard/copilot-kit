// rm, mkdir, rmdir, touch, truncate, sync, shred and fallocate.
import { CmdError, confirm, getopt } from "./cmdutil.mjs";
import { dirOf } from "./vfs.mjs";
import { parseDate } from "./text.mjs";
import { applyMode } from "./cmd-perm.mjs";
import { explicitEntry, fileType, helpVersion, joinPath, lookup, parseSizeArg, q } from "./fsutil.mjs";

const absJoin = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
const lastName = (s) => s.replace(/\/+$/, "").split("/").pop();
const missing = (name) => `${name}: missing operand\nTry '${name} --help' for more information.`;

// Display name for a created ancestor of an operand.
function ancestorName(name, path, p) {
  if (name.startsWith("/")) return p;
  return name.replace(/\/+$/, "").slice(0, Math.max(0, name.replace(/\/+$/, "").length - (path.length - p.length)));
}

export async function rm(args, io) {
  const hv = helpVersion(io, args, "rm", "[OPTION]... [FILE]...", "Remove (unlink) the FILE(s).");
  if (hv !== null) return hv;
  const { o, rest } = getopt("rm", args, "dfiIrRv", {
    dir: "d", force: "f", "interactive=?": "interactive", recursive: "r", verbose: "v", "one-file-system": "x",
    "no-preserve-root": "npr", "preserve-root=?": "pr",
  });
  const fs = io.sys.fs;
  const recursive = o.r || o.R;
  const interactive = o.i || o.interactive === "always" || o.interactive === "" || o.interactive === true ? "always" : o.I || o.interactive === "once" ? "once" : null;
  const force = o.f && !o.i;
  if (!rest.length) {
    if (o.f) return 0;
    throw new CmdError(missing("rm"));
  }
  if (interactive === "once" && (recursive || rest.length > 3)) {
    const what = rest.length === 1 ? `1 argument` : `${rest.length} arguments`;
    if (!(await confirm(io, `rm: remove ${what}${recursive ? " recursively" : ""}? `))) return 0;
  }
  const restricted = (path) =>
    !io.root && (io.sys.host.restrict || []).some((r) => (r.path === path || r.path.startsWith(path + "/")) && !r.users.includes(io.user));
  let status = 0;
  const fail = (name, why) => {
    io.err(`rm: cannot remove ${q(name)}: ${why}\n`);
    status = 1;
  };
  const removeFile = async (name, path, st) => {
    if (interactive === "always" && !(await confirm(io, `rm: remove ${fileType(st)} ${q(name)}? `))) return false;
    const e = fs.remove(path, io.ctx);
    if (e) {
      fail(name, e);
      return false;
    }
    if (o.v) io.out(`removed ${q(name)}\n`);
    return true;
  };
  const removeTree = async (name, path) => {
    const kids = fs.children(path);
    if (kids.length && interactive === "always" && !(await confirm(io, `rm: descend into directory ${q(name)}? `))) return false;
    if (kids.length) {
      const denied = fs.readError(path, io.ctx);
      if (denied) {
        fail(name, denied);
        return false;
      }
    }
    let ok = true;
    for (const k of kids) {
      const cp = absJoin(path, k);
      const cst = fs.stat(cp);
      if (!cst) continue;
      const done = cst.type === "dir" ? await removeTree(joinPath(name, k), cp) : await removeFile(joinPath(name, k), cp, cst);
      ok = ok && done;
    }
    if (!ok) return false;
    if (interactive === "always" && !(await confirm(io, `rm: remove directory ${q(name)}? `))) return false;
    const e = fs.remove(path, io.ctx, { dirOk: true });
    if (e) {
      fail(name, e);
      return false;
    }
    if (o.v) io.out(`removed directory ${q(name)}\n`);
    return true;
  };
  for (const name of rest) {
    const base = lastName(name);
    if (base === "." || base === "..") {
      io.err(`rm: refusing to remove '.' or '..' directory: skipping ${q(name)}\n`);
      status = 1;
      continue;
    }
    const r = lookup(io, name);
    if (r.error) {
      if (!(force && r.error === "No such file or directory")) fail(name, r.error);
      continue;
    }
    if (r.st.type !== "dir") {
      await removeFile(name, r.path, r.st);
      continue;
    }
    if (!recursive) {
      if (!o.d) fail(name, "Is a directory");
      else if (fs.children(r.path).length) fail(name, "Directory not empty");
      else if (!(interactive === "always" && !(await confirm(io, `rm: remove directory ${q(name)}? `)))) {
        const e = fs.remove(r.path, io.ctx, { dirOk: true });
        if (e) fail(name, e);
        else if (o.v) io.out(`removed directory ${q(name)}\n`);
      }
      continue;
    }
    if (r.path === "/" && !o.npr) {
      io.err(`rm: it is dangerous to operate recursively on ${q(name)}\nrm: use --no-preserve-root to override this failsafe\n`);
      status = 1;
      continue;
    }
    if (!o.v && interactive !== "always" && !restricted(r.path)) {
      const e = fs.remove(r.path, io.ctx, { recursive: true });
      if (e) fail(name, e);
      continue;
    }
    await removeTree(name, r.path);
  }
  return status;
}

export async function mkdir(args, io) {
  const hv = helpVersion(io, args, "mkdir", "[OPTION]... DIRECTORY...", "Create the DIRECTORY(ies), if they do not already exist.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("mkdir", args, "m:pvZ", { "mode=": "m", parents: "p", verbose: "v", context: "Z" });
  if (!rest.length) throw new CmdError(missing("mkdir"));
  if (o.m !== undefined && applyMode(o.m, 0o755, true) === null) throw new CmdError(`mkdir: invalid mode ${q(o.m)}`);
  const fs = io.sys.fs;
  let status = 0;
  for (const name of rest) {
    const path = io.abs(name);
    const fail = (why) => {
      io.err(`mkdir: cannot create directory ${q(name)}: ${why}\n`);
      status = 1;
    };
    const existing = fs.get(path);
    if (existing) {
      if (!(o.p && existing.d)) fail("File exists");
      continue;
    }
    const chain = [];
    let p = path;
    for (; p !== "/" && !fs.get(p); p = dirOf(p)) chain.unshift(p);
    const anchor = fs.get(p);
    if (!anchor.d) {
      fail("Not a directory");
      continue;
    }
    if (chain.length > 1 && !o.p) {
      fail("No such file or directory");
      continue;
    }
    const denied = fs.readError(p, io.ctx);
    if (denied) {
      fail(denied);
      continue;
    }
    for (const c of chain) {
      const e = fs.mkdir(c, io.ctx);
      if (e) {
        io.err(`mkdir: cannot create directory ${q(ancestorName(name, path, c))}: ${e}\n`);
        status = 1;
        break;
      }
      const ent = fs.map[c];
      ent.p = c === path && o.m !== undefined ? applyMode(o.m, 0o777 & ~0o022, true) : 0o755;
      if (o.v) io.out(`mkdir: created directory ${q(ancestorName(name, path, c))}\n`);
    }
  }
  return status;
}

export async function rmdir(args, io) {
  const hv = helpVersion(io, args, "rmdir", "[OPTION]... DIRECTORY...", "Remove the DIRECTORY(ies), if they are empty.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("rmdir", args, "pv", { parents: "p", verbose: "v", "ignore-fail-on-non-empty": "ignore" });
  if (!rest.length) throw new CmdError(missing("rmdir"));
  const fs = io.sys.fs;
  let status = 0;
  const one = (name) => {
    const r = lookup(io, name);
    if (o.v) io.out(`rmdir: removing directory, ${q(name)}\n`);
    let why = r.error;
    if (!why && r.st.type !== "dir") why = "Not a directory";
    if (!why && fs.children(r.path).length) {
      if (o.ignore) return false;
      why = "Directory not empty";
    }
    if (!why) why = fs.remove(r.path, io.ctx, { dirOk: true });
    if (why) {
      io.err(`rmdir: failed to remove ${q(name)}: ${why}\n`);
      status = 1;
      return false;
    }
    return true;
  };
  for (const name of rest) {
    if (!one(name) || !o.p) continue;
    let cur = name.replace(/\/+$/, "");
    while (cur.includes("/")) {
      cur = cur.slice(0, cur.lastIndexOf("/")).replace(/\/+$/, "");
      if (!cur || !one(cur)) break;
    }
  }
  return status;
}

function parseStamp(s, nowMs) {
  const m = /^(\d{2}|\d{4})?(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{2}))?$/.exec(s);
  if (!m) return NaN;
  let year = new Date(nowMs).getUTCFullYear();
  if (m[1]) year = m[1].length === 4 ? Number(m[1]) : Number(m[1]) + (Number(m[1]) < 69 ? 2000 : 1900);
  return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
}

export async function touch(args, io) {
  const hv = helpVersion(io, args, "touch", "[OPTION]... FILE...", "Update the access and modification times of each FILE to the current time.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("touch", args, "acd:fhmr:t:", {
    "no-create": "c", "date=": "d", "no-dereference": "h", "reference=": "r", "time=": "time",
  });
  if (!rest.length) throw new CmdError(`touch: missing file operand\nTry 'touch --help' for more information.`);
  const fs = io.sys.fs;
  let when = io.sys.now();
  if (o.r !== undefined) {
    const r = lookup(io, o.r);
    if (r.error) throw new CmdError(`touch: failed to get attributes of ${q(o.r)}: ${r.error}`);
    when = r.st.mtime;
  }
  if (o.d !== undefined) {
    when = parseDate(o.d, when);
    if (!Number.isFinite(when)) throw new CmdError(`touch: invalid date format ${q(o.d)}`);
  }
  if (o.t !== undefined) {
    when = parseStamp(o.t, io.sys.now());
    if (!Number.isFinite(when)) throw new CmdError(`touch: invalid date format ${q(o.t)}`);
  }
  const accessOnly = (o.a || o.time === "atime" || o.time === "access" || o.time === "use") && !o.m;
  let status = 0;
  for (const name of rest) {
    if (name === "-") continue;
    const path = io.abs(name);
    const r = lookup(io, name);
    const fail = (why) => {
      io.err(`touch: cannot touch ${q(name)}: ${why}\n`);
      status = 1;
    };
    if (r.st) {
      const e = fs.canModify(path, io.ctx);
      if (e && r.st.owner !== io.user) {
        fail(e);
        continue;
      }
      const ent = explicitEntry(fs, path);
      if (accessOnly) ent.a = when;
      else ent.m = when;
      fs.changed();
      io.sys.effect(`touch:${path}`);
      continue;
    }
    if (r.error !== "No such file or directory") {
      fail(r.error);
      continue;
    }
    if (o.c) continue;
    const e = fs.writeError(path, io.ctx) || fs.write(path, "", io.ctx, { effect: false });
    if (e) {
      fail(e);
      continue;
    }
    fs.map[path].m = when;
    io.sys.effect(`touch:${path}`);
  }
  return status;
}

export async function truncate(args, io) {
  const hv = helpVersion(io, args, "truncate", "OPTION... FILE...", "Shrink or extend the size of each FILE to the specified size.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("truncate", args, "cor:s:", { "no-create": "c", "io-blocks": "o", "reference=": "r", "size=": "s" });
  if (o.s === undefined && o.r === undefined) throw new CmdError("truncate: you must specify either '--size' or '--reference'\nTry 'truncate --help' for more information.");
  if (!rest.length) throw new CmdError("truncate: missing file operand\nTry 'truncate --help' for more information.");
  const fs = io.sys.fs;
  let op = "=";
  let amount = 0;
  if (o.s !== undefined) {
    const m = /^([-+<>/%]?)\s*(.+)$/.exec(o.s);
    amount = m ? parseSizeArg(m[2]) : NaN;
    op = m?.[1] || "=";
    if (!Number.isFinite(amount)) throw new CmdError(`truncate: Invalid number: ${q(o.s)}`);
    if (o.o) amount *= 4096;
  }
  let refSize = null;
  if (o.r !== undefined) {
    const r = lookup(io, o.r);
    if (r.error) throw new CmdError(`truncate: cannot stat ${q(o.r)}: ${r.error}`);
    refSize = r.st.size;
  }
  let status = 0;
  for (const name of rest) {
    const path = io.abs(name);
    const r = lookup(io, name);
    const fail = (why) => {
      io.err(`truncate: cannot open ${q(name)} for writing: ${why}\n`);
      status = 1;
    };
    if (r.error && (r.error !== "No such file or directory" || o.c)) {
      if (!o.c) fail(r.error);
      continue;
    }
    const werr = fs.writeError(path, io.ctx);
    if (werr) {
      fail(werr);
      continue;
    }
    const cur = r.st ? r.st.size : 0;
    const base = refSize ?? cur;
    const next = {
      "=": refSize !== null && o.s === undefined ? refSize : amount,
      "+": base + amount,
      "-": Math.max(0, base - amount),
      "<": Math.min(cur, amount),
      ">": Math.max(cur, amount),
      "/": amount ? Math.floor(cur / amount) * amount : cur,
      "%": amount ? Math.ceil(cur / amount) * amount : cur,
    }[op];
    if (!r.st) fs.write(path, "", io.ctx, { effect: false });
    const ent = explicitEntry(fs, path);
    if (ent.c !== undefined && !ent.gz) {
      const buf = Buffer.from(ent.c, "utf8");
      if (next <= buf.length) ent.c = buf.subarray(0, next).toString("utf8");
      else if (next - buf.length <= 65536) ent.c += "\0".repeat(next - buf.length);
      else {
        delete ent.c;
        ent.s = next;
        ent.sparse = true;
      }
    } else if (next === 0) {
      delete ent.s;
      delete ent.gz;
      ent.c = "";
    } else ent.s = next;
    ent.m = io.sys.now();
    fs.changed();
    io.sys.effect(`truncate:${path}:${next}`);
    io.sys.hook("onWrite", path);
  }
  return status;
}

export async function shred(args, io) {
  const hv = helpVersion(io, args, "shred", "[OPTION]... FILE...", "Overwrite the specified FILE(s) repeatedly, in order to make it harder to recover the data.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("shred", args, "fn:s:uvxz", {
    force: "f", "iterations=": "n", "random-source=": "rs", "size=": "s", "remove=?": "remove", verbose: "v", exact: "x", zero: "z",
  });
  if (!rest.length) throw new CmdError("shred: missing file operand\nTry 'shred --help' for more information.");
  const fs = io.sys.fs;
  const passes = o.n !== undefined ? Number(o.n) : 3;
  const total = passes + (o.z ? 1 : 0);
  let status = 0;
  for (const name of rest) {
    const path = io.abs(name);
    const r = lookup(io, name);
    const why = r.error || (r.st.type === "dir" ? "Is a directory" : null) || fs.writeError(path, io.ctx);
    if (why) {
      io.err(`shred: ${name}: failed to open for writing: ${why}\n`);
      status = 1;
      continue;
    }
    if (o.v) for (let i = 1; i <= total; i++) io.err(`shred: ${name}: pass ${i}/${total} (${o.z && i === total ? "000000" : "random"})...\n`);
    const ent = explicitEntry(fs, path);
    const size = fs.size(ent);
    delete ent.c;
    delete ent.gz;
    ent.s = size;
    ent.m = io.sys.now();
    fs.changed();
    io.sys.effect(`shred:${path}`);
    io.sys.hook("onWrite", path);
    if (o.u || o.remove !== undefined) {
      if (o.v) io.err(`shred: ${name}: removing\nshred: ${name}: renamed to ${"0".repeat(lastName(name).length)}\n`);
      fs.remove(path, io.ctx);
      if (o.v) io.err(`shred: ${name}: removed\n`);
    }
  }
  return status;
}

export async function fallocate(args, io) {
  const hv = helpVersion(io, args, "fallocate", "[options] <filename>", "Preallocate space to, or deallocate space from a file.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("fallocate", args, "cdil:no:pvxz", {
    "collapse-range": "c", "dig-holes": "d", "insert-range": "i", "length=": "l", "keep-size": "n", "offset=": "o",
    "punch-hole": "p", verbose: "v", posix: "x", "zero-range": "z",
  });
  if (!rest.length) throw new CmdError("fallocate: no filename specified\nTry 'fallocate --help' for more information.");
  if (o.d) return 0;
  if (o.l === undefined) throw new CmdError("fallocate: no length argument specified");
  const len = parseSizeArg(o.l) + (o.o !== undefined ? parseSizeArg(o.o) : 0);
  if (!Number.isFinite(len) || len <= 0) throw new CmdError("fallocate: invalid length value specified");
  const fs = io.sys.fs;
  const name = rest[0];
  const path = io.abs(name);
  const r = lookup(io, name);
  const why = (r.error && r.error !== "No such file or directory" ? r.error : null) || fs.writeError(path, io.ctx);
  if (why) throw new CmdError(`fallocate: cannot open ${name}: ${why}`);
  const cur = r.st ? r.st.size : 0;
  if (len <= cur) return 0;
  if (fs.spaceError(path, len - cur)) {
    if (!r.st) fs.write(path, "", io.ctx, { effect: false });
    throw new CmdError("fallocate: fallocate failed: No space left on device");
  }
  if (!r.st) fs.write(path, "", io.ctx, { effect: false });
  const ent = explicitEntry(fs, path);
  if (!o.n) {
    delete ent.c;
    ent.s = len;
  }
  ent.m = io.sys.now();
  fs.changed();
  io.sys.effect(`alloc:${path}:${len}`);
  io.sys.hook("onWrite", path);
  if (o.v) io.out(`${name}: ${len} B allocated.\n`);
  return 0;
}

export async function unlink(args, io) {
  const hv = helpVersion(io, args, "unlink", "FILE", "Call the unlink function to remove the specified FILE.");
  if (hv !== null) return hv;
  if (args.length !== 1) throw new CmdError(args.length ? `unlink: extra operand ${q(args[1])}\nTry 'unlink --help' for more information.` : missing("unlink"));
  const r = lookup(io, args[0]);
  const why = r.error || (r.st.type === "dir" ? "Is a directory" : null) || io.sys.fs.remove(r.path, io.ctx);
  if (why) throw new CmdError(`unlink: cannot unlink ${q(args[0])}: ${why}`);
  return 0;
}

export const FILEOPS_COMMANDS = { rm, unlink, mkdir, rmdir, touch, truncate, sync: () => 0, shred, fallocate };
