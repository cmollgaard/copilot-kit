// gzip and gunzip. Compressed entries keep the original fields plus
// { gz, comp, s: compressed bytes, orig: original bytes, origS, gzName, gzTime }.
import { gzipSync } from "node:zlib";
import { CmdError, getopt, readInput } from "./cmdutil.mjs";
import { baseOf, encodeBlob } from "./vfs.mjs";
import { joinPath, lookup } from "./fsutil.mjs";

const VERSION = "gzip 1.12\nCopyright (C) 2018 Free Software Foundation, Inc.\nCopyright (C) 1993 Jean-loup Gailly.\nThis is free software.  You may redistribute copies of it under the terms of\nthe GNU General Public License <https://www.gnu.org/licenses/gpl.html>.\nThere is NO WARRANTY, to the extent permitted by law.\n\nWritten by Jean-loup Gailly.\n";
const HELP = `Usage: gzip [OPTION]... [FILE]...
Compress or uncompress FILEs (by default, compress FILES in-place).

Mandatory arguments to long options are mandatory for short options too.

  -c, --stdout      write on standard output, keep original files unchanged
  -d, --decompress  decompress
  -f, --force       force overwrite of output file and compress links
  -h, --help        give this help
  -k, --keep        keep (don't delete) input files
  -l, --list        list compressed file contents
  -L, --license     display software license
  -n, --no-name     do not save or restore the original name and timestamp
  -N, --name        save or restore the original name and timestamp
  -q, --quiet       suppress all warnings
  -r, --recursive   operate recursively on directories
      --rsyncable   make rsync-friendly archive
  -S, --suffix=SUF  use suffix SUF on compressed files
      --synchronous synchronous output (safer if system crashes, but slower)
  -t, --test        test compressed file integrity
  -v, --verbose     verbose mode
  -V, --version     display version number
  -1, --fast        compress faster
  -9, --best        compress better

With no FILE, or when FILE is -, read standard input.

Report bugs to <bug-gzip@gnu.org>.
`;
const KNOWN_SUFFIXES = [".gz", ".z", "-gz", "-z", "_z", ".tgz", ".taz"];

export function origSize(e) {
  if (e.c !== undefined && !e.tarList) return Buffer.byteLength(e.c);
  return e.s ?? 0;
}

export function memberRatio(path, e) {
  if (e.ratio !== undefined) return e.ratio;
  if (e.gz || e.comp) return 1.0;
  return /\.log\b|\/log\//.test(path) ? 0.1 : 0.35;
}

// Compressed size of an entry's data, gzip header included.
export function deflatedSize(e, path, level = 6) {
  const name = baseOf(path).length + 1;
  if (e.tarList) {
    let n = 100;
    for (const m of e.tarList) {
      n += 48;
      if (m.t !== "f") continue;
      if (m.c !== undefined) n += m.c.length > 4194304 ? Math.ceil(Buffer.byteLength(m.c) * 0.12) : gzipSync(Buffer.from(m.c)).length - 18;
      else n += Math.ceil((m.s ?? 0) * memberRatio(m.n, m));
    }
    return n + 18 + name;
  }
  if (e.c !== undefined && Buffer.byteLength(e.c) <= 8388608) return gzipSync(Buffer.from(e.c), { level: Math.min(9, Math.max(1, level)) }).length + name;
  return Math.ceil(origSize(e) * memberRatio(path, e)) + 18 + name;
}

export function compressEntry(e, path, level) {
  const out = { ...e, gz: true, comp: "gzip", s: deflatedSize(e, path, level), orig: origSize(e), origS: e.s, gzName: baseOf(path), gzTime: e.m };
  delete out.implicit;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

export function decompressEntry(e) {
  const out = { ...e };
  for (const k of ["gz", "comp", "orig", "origS", "gzName", "gzTime", "s"]) delete out[k];
  if (e.origS !== undefined) out.s = e.origS;
  return out;
}

const pct = (orig, comp) => (orig ? ((orig - comp) / orig) * 100 : 0).toFixed(1).padStart(5) + "%";
const plainText = (e) => (e.tarList ? encodeBlob(e) : e.c ?? "");

function stripSuffix(path, suffix) {
  const lower = path.toLowerCase();
  for (const s of [suffix, ...KNOWN_SUFFIXES]) {
    if (!lower.endsWith(s.toLowerCase()) || lower.length === s.length) continue;
    const stem = path.slice(0, path.length - s.length);
    if (stem.endsWith("/")) continue;
    return s === ".tgz" || s === ".taz" ? stem + ".tar" : stem;
  }
  return null;
}

export async function gzip(args, io) {
  const prog = io.name === "gunzip" ? "gunzip" : "gzip";
  const { o, rest } = getopt(prog, args, "123456789cdfhklLnNqrS:tvV", {
    stdout: "c", "to-stdout": "c", decompress: "d", uncompress: "d", force: "f", help: "h", keep: "k", list: "l", license: "L",
    "no-name": "n", name: "N", quiet: "q", recursive: "r", "suffix=": "S", test: "t", verbose: "v", version: "V",
    fast: "1", best: "9", rsyncable: "rsyncable", synchronous: "sync",
  });
  if (o.h) {
    io.out(HELP);
    return 0;
  }
  if (o.V || o.L) {
    io.out(VERSION);
    return 0;
  }
  const suffix = o.S ?? ".gz";
  if (!suffix || suffix.includes("/")) throw new CmdError(`gzip: invalid suffix '${suffix}'`);
  const level = Number(Object.keys(o).find((k) => /^[1-9]$/.test(k)) ?? 6);
  const decompress = prog === "gunzip" || o.d;
  const fs = io.sys.fs;
  const sys = io.sys;
  let code = 0;
  const warn = (msg) => {
    if (!o.q) io.err(`gzip: ${msg}\n`);
    if (code === 0) code = 2;
  };
  const fail = (msg) => {
    io.err(`gzip: ${msg}\n`);
    code = 1;
  };
  const verbose = (msg) => {
    if (o.v) io.err(msg);
  };
  const listRows = [];

  const fromStdin = async () => {
    const r = await readInput(io, "-");
    const blob = r.entry;
    if (o.l || o.t || decompress) {
      if (!blob?.gz) return fail("stdin: not in gzip format");
      if (blob.partial) return fail("stdin: unexpected end of file");
      if (o.l) listRows.push([blob.s, blob.orig ?? 0, blob.gzName ?? "stdout"]);
      else if (o.t) verbose("stdin:\t OK\n");
      else io.out(plainText(decompressEntry(blob)));
      return;
    }
    const src = blob ?? { c: r.text };
    io.out(encodeBlob(compressEntry(src, "stdin", level)));
  };

  const one = async (op, top) => {
    if (op === "-") return fromStdin();
    const r = lookup(io, op);
    if (r.error) return fail(`${op}: ${r.error}`);
    const path = r.path;
    if (r.st.type === "dir") {
      if (!o.r) return warn(`${op} is a directory -- ignored`);
      const denied = fs.readError(path, io.ctx);
      if (denied) return fail(`${op}: ${denied}`);
      for (const n of fs.children(path)) await one(joinPath(op, n), false);
      return;
    }
    const denied = fs.readError(path, io.ctx);
    if (denied) return fail(`${op}: ${denied}`);
    sys.noteRead(path);
    const e = r.st.entry;

    if (o.l || o.t || decompress) {
      const stem = stripSuffix(path, suffix);
      if (!o.l && !o.t && !o.c && stem === null) {
        if (!o.r || top || o.v) warn(`${op}: unknown suffix -- ignored`);
        return;
      }
      if (!e.gz) return fail(`${op}: not in gzip format`);
      if (e.partial) return fail(`${op}: unexpected end of file`);
      if (o.l) {
        listRows.push([e.s, e.orig ?? 0, opStem(op, suffix)]);
        return;
      }
      if (o.t) {
        verbose(`${op}:\t OK\n`);
        return;
      }
      const inner = decompressEntry(e);
      if (o.c) {
        verbose(`${op}:\t${pct(e.orig ?? 0, e.s)}\n`);
        io.out(plainText(inner));
        return;
      }
      const dstOp = opStem(op, suffix);
      return replace(op, path, stem, dstOp, e, inner, "gunzip", e.orig ?? 0, e.s);
    }

    const has = [suffix, ...KNOWN_SUFFIXES].find((s) => path.toLowerCase().endsWith(s.toLowerCase()));
    if (has && !o.f) {
      if (!o.r || o.v) warn(`${op} already has ${has} suffix -- unchanged`);
      return;
    }
    const packed = compressEntry(e, path, level);
    if (o.c) {
      verbose(`${op}:\t${pct(packed.orig, packed.s)}\n`);
      io.out(encodeBlob(packed));
      return;
    }
    return replace(op, path, path + suffix, op + suffix, e, packed, "gzip", packed.orig, packed.s);
  };

  function opStem(op, suf) {
    const s = stripSuffix(op, suf);
    return s ?? op;
  }

  function replace(op, path, dst, dstOp, oldEntry, next, kind, orig, comp) {
    const prev = fs.map[dst];
    if (prev && !o.f) return warn(`${dstOp} already exists; not overwritten`);
    if (prev?.d) return warn(`${dstOp} is a directory -- ignored`);
    const merr = fs.canModify(dst, io.ctx) || fs.canModify(path, io.ctx);
    if (merr) return fail(`${dstOp}: ${merr}`);
    const delta = Math.ceil(fs.size(next) / 4096) * 4096 - (prev ? Math.ceil(fs.size(prev) / 4096) * 4096 : 0);
    if (fs.spaceError(dst, delta)) return fail(`${dstOp}: No space left on device`);
    if (!io.root) next.o = io.user;
    if (!o.k) {
      fs.keepParent(path);
      delete fs.map[path];
    }
    fs.map[dst] = next;
    fs.changed();
    sys.effect(`${kind}:${path}`);
    if (!o.k) sys.hook("onRemove", path, oldEntry);
    sys.hook("onWrite", dst);
    verbose(`${op}:\t${pct(orig, comp)} -- ${o.k ? "created" : "replaced with"} ${dstOp}\n`);
  }

  for (const op of rest.length ? rest : ["-"]) await one(op, true);
  if (o.l && listRows.length) {
    const row = (c, u, n) => `${String(c).padStart(19)} ${String(u).padStart(19)} ${pct(u, c)} ${n}\n`;
    let out = "         compressed        uncompressed  ratio uncompressed_name\n";
    let tc = 0;
    let tu = 0;
    for (const [c, u, n] of listRows) {
      out += row(c, u, n);
      tc += c;
      tu += u;
    }
    if (listRows.length > 1) out += row(tc, tu, "(totals)");
    io.out(out);
  }
  return code;
}

export const GZIP_COMMANDS = { gzip, gunzip: gzip };
