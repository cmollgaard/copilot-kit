// cp, mv, ln and install.
import { CmdError, confirm, getopt, userInfo, groupId } from "./cmdutil.mjs";
import { dirOf } from "./vfs.mjs";
import { backupName, copyEntry, explicitEntry, helpVersion, joinPath, lookup, q } from "./fsutil.mjs";
import { applyMode } from "./cmd-perm.mjs";

const absJoin = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);
const lastName = (s) => s.replace(/\/+$/, "").split("/").pop() || s;

// Works out source/destination pairs for cp, mv, ln and install.
function pairs(io, name, rest, o, { single = false } = {}) {
  if (o.t !== undefined) {
    const r = lookup(io, o.t);
    if (r.error) throw new CmdError(`${name}: target directory ${q(o.t)}: ${r.error}`);
    if (r.st.type !== "dir") throw new CmdError(`${name}: target ${q(o.t)} is not a directory`);
    if (!rest.length) throw new CmdError(`${name}: missing file operand\nTry '${name} --help' for more information.`);
    return rest.map((s) => ({ src: s, dst: joinPath(o.t, lastName(s)) }));
  }
  if (!rest.length) throw new CmdError(`${name}: missing file operand\nTry '${name} --help' for more information.`);
  if (rest.length === 1) {
    if (single) return [{ src: rest[0], dst: lastName(rest[0]) }];
    throw new CmdError(`${name}: missing destination file operand after ${q(rest[0])}\nTry '${name} --help' for more information.`);
  }
  const dest = rest[rest.length - 1];
  const srcs = rest.slice(0, -1);
  if (o.T) {
    if (srcs.length > 1) throw new CmdError(`${name}: extra operand ${q(rest[2])}\nTry '${name} --help' for more information.`);
    return [{ src: srcs[0], dst: dest }];
  }
  const d = lookup(io, dest);
  if (!d.error && d.st.type === "dir") return srcs.map((s) => ({ src: s, dst: joinPath(dest, lastName(s)) }));
  if (srcs.length > 1) {
    if (d.error) throw new CmdError(`${name}: target ${q(dest)}: ${d.error}`);
    throw new CmdError(`${name}: target ${q(dest)} is not a directory`);
  }
  return [{ src: srcs[0], dst: dest }];
}

function backupOpts(o) {
  if (!o.b && o.backup === undefined) return null;
  const ctl = typeof o.backup === "string" ? o.backup : process.env.VERSION_CONTROL ?? "existing";
  if (ctl === "none" || ctl === "off") return null;
  return { numbered: ctl === "numbered" || ctl === "t", suffix: o.S ?? "~" };
}

const CP_LONG = {
  archive: "a", recursive: "R", force: "f", interactive: "i", "no-clobber": "n", "update=?": "u", verbose: "v",
  "backup=?": "backup", "suffix=": "S", "target-directory=": "t", "no-target-directory": "T", "preserve=?": "preserve",
  "no-preserve=": "noPreserve", link: "l", "symbolic-link": "s", dereference: "L", "no-dereference": "P",
  "one-file-system": "x", parents: "parents", "sparse=": "sparse", "reflink=?": "reflink", "remove-destination": "rd",
  "strip-trailing-slashes": "sts", "attributes-only": "ao", debug: "debug", context: "Z",
};

export async function cp(args, io) {
  const hv = helpVersion(io, args, "cp", "[OPTION]... [-T] SOURCE DEST\n  or:  cp [OPTION]... SOURCE... DIRECTORY", "Copy SOURCE to DEST, or multiple SOURCE(s) to DIRECTORY.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("cp", args, "abdfHilLnpPrRsS:t:TuvxZ", CP_LONG);
  const fs = io.sys.fs;
  const recursive = o.r || o.R || o.a;
  const preserve = o.a || o.p || (o.preserve !== undefined && o.preserve !== "");
  const backup = backupOpts(o);
  if (o.s) {
    const list = pairs(io, "cp", rest, o);
    for (const p of list) io.err(`cp: cannot create symbolic link ${q(p.dst)}: Operation not supported\n`);
    return 1;
  }
  const err = (s) => io.err(`cp: ${s}\n`);

  const copyFile = async (srcName, srcPath, st, dstName, dstPath) => {
    if (fs.readError(srcPath, io.ctx)) {
      err(`cannot open ${q(srcName)} for reading: Permission denied`);
      return 1;
    }
    const d = lookup(io, dstPath);
    let backupDisp = null;
    if (d.st) {
      if (d.st.type === "dir") {
        err(`cannot overwrite directory ${q(dstName)} with non-directory`);
        return 1;
      }
      if (d.path === srcPath) {
        err(`${q(srcName)} and ${q(dstName)} are the same file`);
        return 1;
      }
      if (o.n) return 0;
      if (o.u && o.u !== "all" && (o.u === "none" || d.st.mtime >= st.mtime)) return 0;
      if (o.i && !(await confirm(io, `cp: overwrite ${q(dstName)}? `))) return 0;
      if (backup) {
        const b = backupName(d.path, { ...backup, fs });
        const mv = fs.move(d.path, b, io.ctx);
        if (mv.error) {
          err(`cannot backup ${q(dstName)}: ${mv.error}`);
          return 1;
        }
        backupDisp = dstName + b.slice(d.path.length);
      }
    } else if (d.error && d.error !== "No such file or directory") {
      err(`cannot create regular file ${q(dstName)}: ${d.error}`);
      return 1;
    }
    const res = copyEntry(io, srcPath, dstPath, { preserve });
    if (res) {
      err(res.kind === "create" ? `cannot create regular file ${q(dstName)}: ${res.error}` : `error writing ${q(dstName)}: ${res.error}`);
      return 1;
    }
    if (o.v) io.out(`${q(srcName)} -> ${q(dstName)}${backupDisp ? ` (backup: ${q(backupDisp)})` : ""}\n`);
    return 0;
  };

  const copyTree = async (srcName, srcPath, st, dstName, dstPath) => {
    const denied = fs.readError(srcPath, io.ctx);
    if (denied) {
      err(`cannot access ${q(srcName)}: ${denied}`);
      return 1;
    }
    const d = fs.stat(dstPath);
    if (d && d.type !== "dir") {
      err(`cannot overwrite non-directory ${q(dstName)} with directory ${q(srcName)}`);
      return 1;
    }
    if (!d) {
      const e = fs.mkdir(dstPath, io.ctx);
      if (e) {
        err(`cannot create directory ${q(dstName)}: ${e}`);
        return 1;
      }
      const ent = fs.map[dstPath];
      ent.p = preserve ? st.mode : st.mode & ~0o022;
      if (preserve && io.root) {
        ent.o = st.owner;
        ent.g = st.group;
      }
      if (o.v) io.out(`${q(srcName)} -> ${q(dstName)}\n`);
    }
    let status = 0;
    for (const name of fs.children(srcPath)) {
      const sp = absJoin(srcPath, name);
      const sst = fs.stat(sp);
      if (!sst) continue;
      const fn = sst.type === "dir" ? copyTree : copyFile;
      status |= await fn(joinPath(srcName, name), sp, sst, joinPath(dstName, name), absJoin(dstPath, name));
    }
    if (preserve && fs.map[dstPath]) fs.map[dstPath].m = st.mtime;
    return status;
  };

  let status = 0;
  for (const p of pairs(io, "cp", rest, o)) {
    const s = lookup(io, p.src);
    if (s.error) {
      err(`cannot stat ${q(p.src)}: ${s.error}`);
      status = 1;
      continue;
    }
    const dstPath = io.abs(p.dst);
    if (s.st.type === "dir") {
      if (!recursive) {
        err(`-r not specified; omitting directory ${q(p.src)}`);
        status = 1;
        continue;
      }
      if (dstPath === s.path || dstPath.startsWith(s.path + "/")) {
        err(`cannot copy a directory, ${q(p.src)}, into itself, ${q(p.dst)}`);
        status = 1;
        continue;
      }
      status |= await copyTree(p.src, s.path, s.st, p.dst, dstPath);
    } else status |= await copyFile(p.src, s.path, s.st, p.dst, dstPath);
  }
  return status;
}

export async function mv(args, io) {
  const hv = helpVersion(io, args, "mv", "[OPTION]... [-T] SOURCE DEST\n  or:  mv [OPTION]... SOURCE... DIRECTORY", "Rename SOURCE to DEST, or move SOURCE(s) to DIRECTORY.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("mv", args, "bfinS:t:TuvZ", {
    "backup=?": "backup", force: "f", interactive: "i", "no-clobber": "n", "suffix=": "S", "target-directory=": "t",
    "no-target-directory": "T", "update=?": "u", verbose: "v", "strip-trailing-slashes": "sts", context: "Z", "no-copy": "noCopy",
  });
  const fs = io.sys.fs;
  const backup = backupOpts(o);
  const err = (s) => io.err(`mv: ${s}\n`);
  let status = 0;
  for (const p of pairs(io, "mv", rest, o)) {
    const s = lookup(io, p.src);
    if (s.error) {
      err(`cannot stat ${q(p.src)}: ${s.error}`);
      status = 1;
      continue;
    }
    const dstPath = io.abs(p.dst);
    if (dstPath === s.path) {
      err(`${q(p.src)} and ${q(p.dst)} are the same file`);
      status = 1;
      continue;
    }
    if (s.st.type === "dir" && dstPath.startsWith(s.path + "/")) {
      err(`cannot move ${q(p.src)} to a subdirectory of itself, ${q(p.dst)}`);
      status = 1;
      continue;
    }
    const d = fs.stat(dstPath);
    let backupDisp = null;
    if (d) {
      if (s.st.type === "dir" && d.type !== "dir") {
        err(`cannot overwrite non-directory ${q(p.dst)} with directory ${q(p.src)}`);
        status = 1;
        continue;
      }
      if (s.st.type !== "dir" && d.type === "dir") {
        err(`cannot overwrite directory ${q(p.dst)} with non-directory`);
        status = 1;
        continue;
      }
      if (o.n) continue;
      if (o.u && o.u !== "all" && (o.u === "none" || d.mtime >= s.st.mtime)) continue;
      if (o.i && !(await confirm(io, `mv: overwrite ${q(p.dst)}? `))) continue;
      if (d.type === "dir") {
        if (fs.children(dstPath).length) {
          err(`cannot move ${q(p.src)} to ${q(p.dst)}: Directory not empty`);
          status = 1;
          continue;
        }
        const re = fs.remove(dstPath, io.ctx, { dirOk: true });
        if (re) {
          err(`cannot move ${q(p.src)} to ${q(p.dst)}: ${re}`);
          status = 1;
          continue;
        }
      } else if (backup) {
        const b = backupName(dstPath, { ...backup, fs });
        const r = fs.move(dstPath, b, io.ctx);
        if (r.error) {
          err(`cannot backup ${q(p.dst)}: ${r.error}`);
          status = 1;
          continue;
        }
        backupDisp = p.dst + b.slice(dstPath.length);
      }
    }
    const parent = fs.get(dirOf(dstPath));
    const perm = fs.canModify(s.path, io.ctx) || fs.canModify(dstPath, io.ctx);
    const why = !parent ? "No such file or directory" : !parent.d ? "Not a directory" : perm;
    if (why) {
      err(`cannot move ${q(p.src)} to ${q(p.dst)}: ${why}`);
      status = 1;
      continue;
    }
    const r = fs.move(s.path, dstPath, io.ctx);
    if (r.error) {
      err(r.error === "No space left on device" ? `error writing ${q(p.dst)}: ${r.error}` : `cannot move ${q(p.src)} to ${q(p.dst)}: ${r.error}`);
      status = 1;
      continue;
    }
    if (o.v) io.out(`renamed ${q(p.src)} -> ${q(p.dst)}${backupDisp ? ` (backup: ${q(backupDisp)})` : ""}\n`);
  }
  return status;
}

export async function ln(args, io) {
  const hv = helpVersion(io, args, "ln", "[OPTION]... [-T] TARGET LINK_NAME\n  or:  ln [OPTION]... TARGET\n  or:  ln [OPTION]... TARGET... DIRECTORY", "Create links. Hard links by default, symbolic links with --symbolic.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("ln", args, "bdfFinLPrsS:t:Tv", {
    "backup=?": "backup", directory: "d", force: "f", interactive: "i", "no-dereference": "n", logical: "L", physical: "P",
    relative: "r", symbolic: "s", "suffix=": "S", "target-directory=": "t", "no-target-directory": "T", verbose: "v",
  });
  const fs = io.sys.fs;
  let status = 0;
  for (const p of pairs(io, "ln", rest, o, { single: true })) {
    if (o.s) {
      io.err(`ln: failed to create symbolic link ${q(p.dst)}: Operation not supported\n`);
      status = 1;
      continue;
    }
    const s = lookup(io, p.src);
    if (s.error) {
      io.err(`ln: failed to access ${q(p.src)}: ${s.error}\n`);
      status = 1;
      continue;
    }
    if (s.st.type === "dir") {
      io.err(`ln: ${q(p.src)}: hard link not allowed for directory\n`);
      status = 1;
      continue;
    }
    const dstPath = io.abs(p.dst);
    if (fs.get(dstPath)) {
      if (!o.f) {
        io.err(`ln: failed to create hard link ${q(p.dst)}: File exists\n`);
        status = 1;
        continue;
      }
      const re = fs.remove(dstPath, io.ctx);
      if (re) {
        io.err(`ln: cannot remove ${q(p.dst)}: ${re}\n`);
        status = 1;
        continue;
      }
    }
    const res = copyEntry(io, s.path, dstPath, { preserve: true, effect: "link" });
    if (res) {
      io.err(`ln: failed to create hard link ${q(p.dst)} => ${q(p.src)}: ${res.error}\n`);
      status = 1;
      continue;
    }
    if (o.v) io.out(`${q(p.dst)} => ${q(p.src)}\n`);
  }
  return status;
}

export async function install(args, io) {
  const hv = helpVersion(io, args, "install", "[OPTION]... [-T] SOURCE DEST\n  or:  install [OPTION]... SOURCE... DIRECTORY\n  or:  install [OPTION]... -d DIRECTORY...", "Copy files and set attributes.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("install", args, "bcCdDg:m:o:pst:TvS:Z", {
    "backup=?": "backup", compare: "C", directory: "d", "group=": "g", "mode=": "m", "owner=": "o",
    "preserve-timestamps": "p", strip: "s", "strip-program=": "sp", "suffix=": "S", "target-directory=": "t",
    "no-target-directory": "T", verbose: "v", "preserve-context": "pc", context: "Z",
  });
  const fs = io.sys.fs;
  if (o.o !== undefined && !userInfo(io.sys, o.o)) throw new CmdError(`install: invalid user ${q(o.o)}`);
  if (o.g !== undefined && groupId(io.sys, o.g) === undefined) throw new CmdError(`install: invalid group ${q(o.g)}`);
  const setAttrs = (path, disp, isDir) => {
    const e = explicitEntry(fs, path);
    if (o.m !== undefined) {
      const m = applyMode(o.m, isDir ? 0o755 : 0o644, isDir);
      if (m === null) throw new CmdError(`install: invalid mode ${q(o.m)}`);
      e.p = m;
    } else e.p = 0o755;
    if (o.o !== undefined || o.g !== undefined) {
      if (!io.root) {
        io.err(`install: cannot change ownership of ${q(disp)}: Operation not permitted\n`);
        return 1;
      }
      if (o.o !== undefined) e.o = o.o;
      if (o.g !== undefined) e.g = o.g;
      io.sys.effect(`chown:${path}:${e.o ?? ""}:${e.g ?? ""}`);
    }
    return 0;
  };
  const mkdirs = (name, path) => {
    const chain = [];
    for (let p = path; p !== "/" && !fs.get(p); p = dirOf(p)) chain.unshift(p);
    for (const p of chain) {
      const e = fs.mkdir(p, io.ctx);
      const disp = name.startsWith("/") ? p : name.slice(0, name.length - (path.length - p.length));
      if (e) {
        io.err(`install: cannot create directory ${q(disp)}: ${e}\n`);
        return 1;
      }
      fs.map[p].p = 0o755;
      if (o.v) io.err(`install: creating directory ${q(disp)}\n`);
    }
    return 0;
  };
  let status = 0;
  if (o.d) {
    if (!rest.length) throw new CmdError("install: missing file operand\nTry 'install --help' for more information.");
    for (const name of rest) {
      const path = io.abs(name);
      if (mkdirs(name, path)) {
        status = 1;
        continue;
      }
      status |= setAttrs(path, name, true);
    }
    return status;
  }
  if (o.D && rest.length >= 2 && o.t === undefined) {
    const dest = rest[rest.length - 1];
    status |= mkdirs(dirOf(dest) === "/" ? "/" : dest.replace(/\/[^/]*$/, ""), dirOf(io.abs(dest)));
  }
  for (const p of pairs(io, "install", rest, o)) {
    const s = lookup(io, p.src);
    if (s.error) {
      io.err(`install: cannot stat ${q(p.src)}: ${s.error}\n`);
      status = 1;
      continue;
    }
    if (s.st.type === "dir") {
      io.err(`install: omitting directory ${q(p.src)}\n`);
      status = 1;
      continue;
    }
    const dstPath = io.abs(p.dst);
    const res = copyEntry(io, s.path, dstPath, { preserve: !!o.p });
    if (res) {
      io.err(res.kind === "create" ? `install: cannot create regular file ${q(p.dst)}: ${res.error}\n` : `install: error writing ${q(p.dst)}: ${res.error}\n`);
      status = 1;
      continue;
    }
    status |= setAttrs(dstPath, p.dst, false);
    if (o.v) io.out(`${q(p.src)} -> ${q(p.dst)}\n`);
  }
  return status;
}

export const CPMV_COMMANDS = { cp, mv, ln, link: (a, io) => ln(["-T", ...a], io), install };
