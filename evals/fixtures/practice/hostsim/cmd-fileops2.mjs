// realpath, readlink, mktemp, dd and cmp.
import { CmdError, getopt, readInput } from "./cmdutil.mjs";
import { dirOf, normPath } from "./vfs.mjs";
import { helpVersion, lookup, parseSizeArg, q } from "./fsutil.mjs";

// Resolves a name. mode "e": everything must exist; "f": all but the last; "m": nothing.
function canonical(io, name, mode) {
  const path = io.abs(name);
  const fs = io.sys.fs;
  const parts = path.split("/").filter(Boolean);
  let cur = "/";
  for (let i = 0; i < parts.length; i++) {
    cur = cur === "/" ? `/${parts[i]}` : `${cur}/${parts[i]}`;
    const e = fs.get(cur);
    const last = i === parts.length - 1;
    if (mode === "m") continue;
    if (!e) {
      if (last && mode === "f") return { path };
      return { error: fs.readError(dirOf(cur), io.ctx) || "No such file or directory" };
    }
    if (!last && !e.d) return { error: "Not a directory" };
  }
  return { path };
}

function relative(from, to) {
  const a = from.split("/").filter(Boolean);
  const b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  const up = a.slice(i).map(() => "..");
  return [...up, ...b.slice(i)].join("/") || ".";
}

export async function realpath(args, io) {
  const hv = helpVersion(io, args, "realpath", "[OPTION]... FILE...", "Print the resolved absolute file name; all but the last component must exist.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("realpath", args, "emLPqsz", {
    "canonicalize-existing": "e", "canonicalize-missing": "m", logical: "L", physical: "P", quiet: "q", strip: "s",
    "no-symlinks": "s", zero: "z", "relative-to=": "relTo", "relative-base=": "relBase",
  });
  if (!rest.length) throw new CmdError("realpath: missing operand\nTry 'realpath --help' for more information.");
  const mode = o.e ? "e" : o.m ? "m" : "f";
  let status = 0;
  for (const name of rest) {
    const r = canonical(io, name, mode);
    if (r.error) {
      if (!o.q) io.err(`realpath: ${name}: ${r.error}\n`);
      status = 1;
      continue;
    }
    let out = r.path;
    const relTo = o.relTo !== undefined ? normPath(io.abs(o.relTo)) : null;
    const relBase = o.relBase !== undefined ? normPath(io.abs(o.relBase)) : relTo;
    if (relTo && relBase && (out === relBase || out.startsWith(relBase === "/" ? "/" : relBase + "/"))) out = relative(relTo, out);
    io.out(out + (o.z ? "\0" : "\n"));
  }
  return status;
}

export async function readlink(args, io) {
  const hv = helpVersion(io, args, "readlink", "[OPTION]... FILE...", "Print value of a symbolic link or canonical file name.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("readlink", args, "femnqsvz", {
    canonicalize: "f", "canonicalize-existing": "e", "canonicalize-missing": "m", "no-newline": "n", quiet: "q",
    silent: "s", verbose: "v", zero: "z",
  });
  if (!rest.length) throw new CmdError("readlink: missing operand\nTry 'readlink --help' for more information.");
  const mode = o.e ? "e" : o.m ? "m" : o.f ? "f" : null;
  let status = 0;
  for (const name of rest) {
    if (!mode) {
      if (o.v) io.err(`readlink: ${name}: ${lookup(io, name).error ?? "Invalid argument"}\n`);
      status = 1;
      continue;
    }
    const r = canonical(io, name, mode);
    if (r.error) {
      if (o.v) io.err(`readlink: ${name}: ${r.error}\n`);
      status = 1;
      continue;
    }
    io.out(r.path + (o.z ? "\0" : o.n && rest.length === 1 ? "" : "\n"));
  }
  return status;
}

let tempCounter = 0;
const TEMP_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

export async function mktemp(args, io) {
  const hv = helpVersion(io, args, "mktemp", "[OPTION]... [TEMPLATE]", "Create a temporary file or directory, safely, and print its name.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("mktemp", args, "dp:qtu", {
    directory: "d", "dry-run": "u", quiet: "q", "suffix=": "suffix", "tmpdir=?": "p",
  });
  if (rest.length > 1) throw new CmdError(`mktemp: too many templates\nTry 'mktemp --help' for more information.`);
  const fs = io.sys.fs;
  let template = rest[0] ?? "tmp.XXXXXXXXXX";
  let suffix = o.suffix ?? "";
  if (o.suffix === undefined) {
    const m = /X+([^X/]*)$/.exec(template);
    if (m && m[1]) {
      suffix = m[1];
      template = template.slice(0, -suffix.length);
    }
  } else if (!/X$/.test(template)) throw new CmdError(`mktemp: with --suffix, template ${q(template)} must end in X`);
  const xs = /X*$/.exec(template)[0].length;
  if (xs < 3) throw new CmdError(`mktemp: too few X's in template ${q(template + suffix)}`);
  const tmpdir = typeof o.p === "string" && o.p ? o.p : io.env.TMPDIR || "/tmp";
  const useDir = o.p !== undefined || o.t || !rest.length;
  if (useDir && template.includes("/") && (o.p !== undefined || o.t)) throw new CmdError(`mktemp: invalid template, ${q(template)}, contains directory separator`);
  const base = useDir ? `${tmpdir.replace(/\/+$/, "")}/${template}` : template;
  let seed = (io.sys.now() / 1000) ^ (++tempCounter * 2654435761);
  const rand = () => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return TEMP_CHARS[seed % TEMP_CHARS.length];
  };
  const name = base.slice(0, base.length - xs) + Array.from({ length: xs }, rand).join("") + suffix;
  const path = io.abs(name);
  if (!o.u) {
    const e = o.d ? fs.mkdir(path, io.ctx) : fs.writeError(path, io.ctx) || fs.write(path, "", io.ctx);
    if (e) {
      if (!o.q) io.err(`mktemp: failed to create ${o.d ? "directory" : "file"} via template ${q(base + suffix)}: ${e}\n`);
      return 1;
    }
    fs.map[path].p = o.d ? 0o700 : 0o600;
  }
  io.out(name + "\n");
  return 0;
}

function ddHuman(n) {
  const fmt = (base, units) => {
    let v = n;
    let i = -1;
    while (v >= base && i < units.length - 1) {
      v /= base;
      i++;
    }
    return (v < 10 ? v.toFixed(1) : String(Math.round(v))) + " " + units[i];
  };
  return `${fmt(1000, ["kB", "MB", "GB", "TB", "PB"])}, ${fmt(1024, ["KiB", "MiB", "GiB", "TiB", "PiB"])}`;
}

function ddSeconds(s) {
  return s >= 1 ? s.toFixed(s >= 100 ? 0 : s >= 10 ? 1 : 2) : s.toPrecision(3).replace(/0+$/, "").replace(/\.$/, "");
}

export async function dd(args, io) {
  const hv = helpVersion(io, args, "dd", "[OPERAND]...\n  or:  dd OPTION", "Copy a file, converting and formatting according to the operands.");
  if (hv !== null) return hv;
  const op = { bs: null, ibs: 512, obs: 512, count: null, skip: 0, seek: 0, status: "", conv: "", if: "-", of: "-" };
  for (const a of args) {
    const m = /^(if|of|bs|ibs|obs|cbs|count|skip|seek|iseek|oseek|status|conv|iflag|oflag)=(.*)$/s.exec(a);
    if (!m) throw new CmdError(`dd: unrecognized operand ${q(a)}\nTry 'dd --help' for more information.`);
    const k = { iseek: "skip", oseek: "seek" }[m[1]] ?? m[1];
    if (["bs", "ibs", "obs", "count", "skip", "seek", "cbs"].includes(k)) {
      const v = parseSizeArg(m[2].replace(/c$/, "").replace(/w$/, "").replace(/b$/, "") || "0") * (/b$/.test(m[2]) ? 512 : /w$/.test(m[2]) ? 2 : 1);
      if (!Number.isFinite(v) || v < 0) throw new CmdError(`dd: invalid number: ${q(m[2])}`);
      op[k] = v;
    } else op[k] = m[2];
  }
  if (op.bs) op.ibs = op.obs = op.bs;
  const fs = io.sys.fs;
  const notrunc = op.conv.split(",").includes("notrunc");
  let srcBytes;
  let srcText = null;
  if (op.if === "/dev/zero" || op.if === "/dev/urandom" || op.if === "/dev/random") srcBytes = Infinity;
  else if (op.if === "-") {
    srcText = await io.stdin();
    srcBytes = Buffer.byteLength(srcText);
  } else {
    const r = lookup(io, op.if);
    const why = r.error || fs.readError(r.path, io.ctx);
    if (why) throw new CmdError(`dd: failed to open ${q(op.if)}: ${why}`);
    if (r.st.type === "dir") throw new CmdError(`dd: error reading ${q(op.if)}: Is a directory`);
    io.sys.noteRead(r.path);
    srcBytes = r.st.size;
    if (r.st.entry.c !== undefined && !r.st.entry.gz) srcText = r.st.entry.c;
  }
  let bytes = Math.max(0, srcBytes - op.skip * op.ibs);
  if (op.count !== null) bytes = Math.min(bytes, op.count * op.ibs);
  if (!Number.isFinite(bytes)) {
    if (op.of === "-" || op.of === "/dev/null") throw new CmdError("dd: refusing to copy an endless input without count= in this environment");
  }
  let written = bytes;
  let error = null;
  if (op.of !== "-" && op.of !== "/dev/null") {
    const path = io.abs(op.of);
    const why = fs.writeError(path, io.ctx);
    if (why) throw new CmdError(`dd: failed to open ${q(op.of)}: ${why}`);
    const prev = fs.get(path);
    const prevSize = prev && !prev.d ? fs.size(prev) : 0;
    const offset = op.seek * op.obs;
    const room = fs.free(fs.mountFor(path) ?? { size: Infinity, mount: "/" }) + Math.ceil(prevSize / 4096) * 4096;
    let target = offset + bytes;
    if (notrunc) target = Math.max(target, prevSize);
    if (target - (notrunc ? prevSize : 0) > room || !Number.isFinite(target)) {
      written = Math.max(0, Math.floor((room - offset) / 4096) * 4096);
      target = offset + written;
      error = "No space left on device";
    }
    const text = srcText !== null && target < 1048576 && offset === 0 ? Buffer.from(srcText).subarray(op.skip * op.ibs, op.skip * op.ibs + written).toString() : null;
    fs.map[path] = { ...(prev && !prev.d ? prev : { o: io.user, p: 0o644 }), m: io.sys.now() };
    const ent = fs.map[path];
    delete ent.gz;
    if (text !== null) {
      ent.c = text;
      delete ent.s;
    } else {
      delete ent.c;
      ent.s = target;
    }
    fs.changed();
    io.sys.effect(`write:${path}`);
    io.sys.hook("onWrite", path);
  } else if (op.of === "-" && srcText !== null) io.out(Buffer.from(srcText).subarray(op.skip * op.ibs, op.skip * op.ibs + bytes).toString());
  if (error) io.err(`dd: error writing ${q(op.of)}: ${error}\n`);
  if (op.status !== "none") {
    const inFull = Math.floor((error ? written : bytes) / op.ibs);
    const inPart = (error ? written : bytes) % op.ibs ? 1 : 0;
    const outFull = Math.floor(written / op.obs);
    const outPart = written % op.obs ? 1 : 0;
    const secs = written / 5e8 + 0.000137;
    const rate = ddHuman(written / secs).split(",")[0];
    io.err(`${inFull}+${inPart} records in\n${outFull}+${outPart} records out\n`);
    if (op.status !== "noxfer") {
      const amount = written >= 1000 ? `${written} bytes (${ddHuman(written)}) copied` : `${written} bytes copied`;
      io.err(`${amount}, ${ddSeconds(secs)} s, ${rate}/s\n`);
    }
  }
  return error ? 1 : 0;
}

function contentKey(r) {
  if (!r.binary) return null;
  const e = r.entry || {};
  return JSON.stringify([e.c, e.s, e.gz, e.bk, e.tarList, e.orig]);
}

export async function cmp(args, io) {
  const hv = helpVersion(io, args, "cmp", "[OPTION]... FILE1 [FILE2 [SKIP1 [SKIP2]]]", "Compare two files byte by byte.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("cmp", args, "bi:ln:s", { "print-bytes": "b", "ignore-initial=": "i", verbose: "l", "bytes=": "n", quiet: "s", silent: "s" });
  if (!rest.length) throw new CmdError("cmp: missing operand after 'cmp'\nTry 'cmp --help' for more information.", 2);
  const names = [rest[0], rest[1] ?? "-"];
  const inputs = [];
  for (const n of names) {
    const r = await readInput(io, n);
    if (r.error) throw new CmdError(`cmp: ${n}: ${r.error}`, 2);
    inputs.push(r);
  }
  const [a, b] = inputs;
  const ka = contentKey(a);
  const kb = contentKey(b);
  if (ka !== null || kb !== null) {
    if (ka === kb) return 0;
    if (!o.s) io.out(`${names[0]} ${names[1]} differ: byte 1, line 1\n`);
    return 1;
  }
  const skip = (o.i ? parseSizeArg(o.i) : 0) || 0;
  let ta = Buffer.from(a.text).subarray(skip + (Number(rest[2]) || 0));
  let tb = Buffer.from(b.text).subarray(skip + (Number(rest[3]) || 0));
  if (o.n !== undefined) {
    ta = ta.subarray(0, Number(o.n));
    tb = tb.subarray(0, Number(o.n));
  }
  let line = 1;
  let diff = false;
  const n = Math.min(ta.length, tb.length);
  for (let i = 0; i < n; i++) {
    if (ta[i] !== tb[i]) {
      if (o.s) return 1;
      if (o.l) {
        io.out(`${String(i + 1).padStart(String(n).length)} ${ta[i].toString(8).padStart(3)} ${tb[i].toString(8).padStart(3)}\n`);
        diff = true;
        continue;
      }
      const extra = o.b ? ` is ${ta[i].toString(8).padStart(3)} ${String.fromCharCode(ta[i])} ${tb[i].toString(8).padStart(3)} ${String.fromCharCode(tb[i])}` : "";
      io.out(`${names[0]} ${names[1]} differ: byte ${i + 1}, line ${line}${extra}\n`);
      return 1;
    }
    if (ta[i] === 10) line++;
  }
  if (ta.length !== tb.length) {
    const short = ta.length < tb.length ? names[0] : names[1];
    if (!o.s) io.err(n === 0 ? `cmp: EOF on ${short} which is empty\n` : `cmp: EOF on ${short} after byte ${n}, line ${line}\n`);
    return 1;
  }
  return diff ? 1 : 0;
}

export const FILEOPS2_COMMANDS = { realpath, readlink, mktemp, dd, cmp };
