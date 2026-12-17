// du and file.
import { CmdError, getopt } from "./cmdutil.mjs";
import { globToRegex } from "./shell.mjs";
import { strftime } from "./text.mjs";
import { human } from "./vfs.mjs";
import { allocBytes, helpVersion, joinPath, lookup, parseBlockSize, parseSizeArg, q } from "./fsutil.mjs";

export async function du(args, io) {
  const hv = helpVersion(io, args, "du", "[OPTION]... [FILE]...", "Summarize device usage of the set of FILEs, recursively for directories.");
  if (hv !== null) return hv;
  const { o, all, rest } = getopt("du", args, "0abB:cd:DhHklLmPsSt:xX:", {
    null: "0", all: "a", "apparent-size": "apparent", "block-size=": "B", bytes: "b", total: "c", "max-depth=": "d",
    "dereference-args": "D", "human-readable": "h", inodes: "inodes", dereference: "L", "no-dereference": "P", "count-links": "l",
    separate: "S", "separate-dirs": "S", si: "si", summarize: "s", "threshold=": "t", time: "time", "time-style=": "timeStyle",
    "one-file-system": "x", "exclude=": "exclude", "exclude-from=": "X",
  });
  const fs = io.sys.fs;
  if (o.s && o.d !== undefined && Number(o.d) !== 0) throw new CmdError(`du: warning: summarizing conflicts with --max-depth=${o.d}\nTry 'du --help' for more information.`);
  if (o.s && o.a) throw new CmdError("du: cannot both summarize and show all entries\nTry 'du --help' for more information.");
  const maxDepth = o.s ? 0 : o.d !== undefined ? Number(o.d) : Infinity;
  if (!Number.isInteger(maxDepth) && maxDepth !== Infinity) throw new CmdError(`du: invalid maximum depth ${q(o.d)}`);
  const apparent = o.apparent || o.b;
  let bs = { size: 1024, suffix: "" };
  if (o.b) bs = { size: 1, suffix: "" };
  if (o.k) bs = { size: 1024, suffix: "" };
  if (o.m) bs = { size: 1048576, suffix: "" };
  if (o.B !== undefined) {
    bs = parseBlockSize(o.B);
    if (!bs) throw new CmdError(`du: invalid --block-size argument ${q(o.B)}`);
  }
  let threshold = 0;
  if (o.t !== undefined) {
    threshold = o.t.startsWith("-") ? -parseSizeArg(o.t.slice(1)) : parseSizeArg(o.t);
    if (Number.isNaN(threshold)) throw new CmdError(`du: invalid --threshold argument ${q(o.t)}`);
  }
  const excludes = (all.exclude || (o.exclude !== undefined ? [o.exclude] : [])).map((p) => globToRegex(p, { slash: true }));
  const excluded = (disp, name) => excludes.some((re) => re.test(name) || re.test(disp));
  const fmt = (n) => (o.inodes ? String(n) : o.h ? human(n) : o.si ? human(n, true) : Math.ceil(n / bs.size) + bs.suffix);
  const eol = o[0] ? "\0" : "\n";
  const timeCol = (t) => (o.time ? strftime(o.timeStyle === "full-iso" ? "%Y-%m-%d %H:%M:%S" : o.timeStyle === "iso" ? "%Y-%m-%d" : "%Y-%m-%d %H:%M", t) + "\t" : "");
  const show = (n) => (threshold >= 0 ? n >= threshold : n <= -threshold);
  const sizeOf = (st) => (o.inodes ? 1 : apparent ? st.size : allocBytes(st));
  let status = 0;
  let grand = 0;

  const walk = (path, disp, depth, mount) => {
    const st = fs.stat(path);
    let total = sizeOf(st);
    let newest = st.mtime;
    if (st.type === "dir") {
      const denied = fs.readError(path, io.ctx);
      if (denied) {
        io.err(`du: cannot read directory ${q(disp)}: ${denied}\n`);
        status = 1;
      } else if (!(o.x && (fs.mountFor(path)?.mount ?? "/") !== mount)) {
        for (const name of fs.children(path)) {
          const childPath = path === "/" ? `/${name}` : `${path}/${name}`;
          const childDisp = joinPath(disp, name);
          if (excluded(childDisp, name)) continue;
          const cst = fs.stat(childPath);
          if (!cst) continue;
          if (cst.type === "dir") {
            if (o.x && (fs.mountFor(childPath)?.mount ?? "/") !== mount) continue;
            const sub = walk(childPath, childDisp, depth + 1, mount);
            if (!o.S) total += sub.total;
            newest = Math.max(newest, sub.newest);
          } else {
            const n = sizeOf(cst);
            total += n;
            newest = Math.max(newest, cst.mtime);
            if (o.a && depth + 1 <= maxDepth && show(n)) io.out(`${fmt(n)}\t${timeCol(cst.mtime)}${childDisp}${eol}`);
          }
        }
      }
    }
    if ((depth <= maxDepth || st.type !== "dir") && show(total) && (st.type === "dir" || depth === 0)) io.out(`${fmt(total)}\t${timeCol(newest)}${disp}${eol}`);
    return { total, newest };
  };

  for (const name of rest.length ? rest : ["."]) {
    const r = lookup(io, name);
    if (r.error) {
      io.err(`du: cannot access ${q(name)}: ${r.error}\n`);
      status = 1;
      continue;
    }
    grand += walk(r.path, name, 0, fs.mountFor(r.path)?.mount ?? "/").total;
  }
  if (o.c) io.out(`${fmt(grand)}\t${o.time ? strftime("%Y-%m-%d %H:%M", io.sys.now()) + "\t" : ""}total${eol}`);
  return status;
}

const ELF_DIRS = /^\/(usr\/)?(s?bin|lib|lib64|libexec)\//;
const ELF_EXEC = "ELF 64-bit LSB pie executable, x86-64, version 1 (SYSV), dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, BuildID[sha1]=3f1c0e8a9b2d4c5e6f708192a3b4c5d6e7f80912, for GNU/Linux 3.2.0, stripped";
const ELF_SO = "ELF 64-bit LSB shared object, x86-64, version 1 (SYSV), dynamically linked, BuildID[sha1]=8c2d9e0f1a2b3c4d5e6f708192a3b4c5d6e7f809, stripped";

function gzipDesc(entry) {
  const parts = ["gzip compressed data"];
  if (entry.gzName) parts.push(`was "${entry.gzName}"`);
  if (entry.gzTime) parts.push(`last modified: ${strftime("%a %b %e %H:%M:%S %Y", entry.gzTime)}`);
  parts.push("from Unix");
  const orig = entry.orig ?? (entry.c !== undefined ? Buffer.byteLength(entry.c) : null);
  if (orig !== null) parts.push(`original size modulo 2^32 ${orig % 4294967296}`);
  return parts.join(", ");
}

function scriptKind(first) {
  const m = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(first);
  if (!m) return null;
  const prog = (m[1].endsWith("/env") ? m[2] ?? "" : m[1]).split("/").pop();
  if (prog === "bash") return ["Bourne-Again shell script", "text/x-shellscript"];
  if (prog === "sh" || prog === "dash") return ["POSIX shell script", "text/x-shellscript"];
  if (/^python/.test(prog)) return ["Python script", "text/x-script.python"];
  if (prog === "node") return ["Node.js script", "application/javascript"];
  if (prog === "perl") return ["Perl script", "text/x-perl"];
  return [`a ${m[1]}${m[2] ? " " + m[2] : ""} script`, "text/plain"];
}

// Returns [description, mime type, charset].
function describe(path, st, text, opts) {
  const e = st.entry;
  if (st.type === "dir") return ["directory", "inode/directory", "binary"];
  if (st.size === 0) return ["empty", "inode/x-empty", "binary"];
  if (e.gz) {
    if (opts.z && e.tarList) return [`POSIX tar archive (GNU) (${gzipDesc(e)})`, "application/x-tar", "binary"];
    if (opts.z && e.c !== undefined) {
      const inner = describe(path, { type: "file", size: Buffer.byteLength(e.c), entry: { c: e.c } }, e.c, {});
      return [`${inner[0]} (${gzipDesc(e)})`, inner[1], inner[2]];
    }
    return [gzipDesc(e), "application/gzip", "binary"];
  }
  if (e.tarList) return ["POSIX tar archive (GNU)", "application/x-tar", "binary"];
  if (e.ftype) return [e.ftype, e.mime ?? "application/octet-stream", "binary"];
  if (text === null) {
    if (ELF_DIRS.test(path)) return /\.so(\.|$)/.test(path) ? [ELF_SO, "application/x-sharedlib", "binary"] : [ELF_EXEC, "application/x-pie-executable", "binary"];
    return ["data", "application/octet-stream", "binary"];
  }
  // eslint-disable-next-line no-control-regex
  const ascii = !/[^\x00-\x7f]/.test(text);
  const charset = ascii ? "us-ascii" : "utf-8";
  const enc = ascii ? "ASCII text" : "Unicode text, UTF-8 text";
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((l) => l.length));
  let tail = "";
  if (text.includes("\r\n")) tail += ", with CRLF line terminators";
  if (longest > 300) tail += `, with very long lines (${longest})`;
  if (!text.includes("\n")) tail += ", with no line terminators";
  const script = scriptKind(lines[0]);
  if (script) return [`${script[0]}, ${enc} executable${tail}`, script[1], charset];
  const head = text.trimStart();
  if (/^-----BEGIN CERTIFICATE-----/.test(head)) return ["PEM certificate", "text/plain", charset];
  if (/^-----BEGIN OPENSSH PRIVATE KEY-----/.test(head)) return ["OpenSSH private key", "text/plain", charset];
  if (/^-----BEGIN (RSA |EC )?PRIVATE KEY-----/.test(head)) return [/^-----BEGIN RSA/.test(head) ? "PEM RSA private key" : "ASCII text", "text/plain", charset];
  if (/^<\?xml/.test(head)) return [`XML 1.0 document, ${enc}${tail}`, "text/xml", charset];
  if (/^<!doctype html|^<html/i.test(head)) return [`HTML document, ${enc}${tail}`, "text/html", charset];
  if (/^[[{]/.test(head)) {
    try {
      JSON.parse(text);
      return ["JSON text data", "application/json", charset];
    } catch {
      // not JSON
    }
  }
  return [`${enc}${tail}`, "text/plain", charset];
}

export async function file(args, io) {
  if (args.includes("--version")) {
    io.out("file-5.45\nmagic file from /etc/magic:/usr/share/misc/magic\n");
    return 0;
  }
  const { o, rest } = getopt("file", args, "0bcEhiklLNnprsSvzZf:F:m:", {
    brief: "b", mime: "i", "mime-type": "mimeType", "mime-encoding": "mimeEncoding", "no-dereference": "h", dereference: "L",
    "no-pad": "N", "no-buffer": "n", "preserve-date": "p", raw: "r", "special-files": "s", uncompress: "z", "uncompress-noreport": "Z",
    "files-from=": "f", "separator=": "F", "magic-file=": "m", "keep-going": "k", "print0": "0", help: "help",
  });
  if (o.help) {
    io.out("Usage: file [-bcCdEhikLlNnprsSvzZ0] [--apple] [--extension] [--mime-encoding]\n            [--mime-type] [-e <testname>] [-F <separator>]  [-f <namefile>]\n            [-m <magicfiles>] [-P <parameter=value>] [--exclude-quiet]\n            <file> ...\n");
    return 0;
  }
  let names = rest;
  if (o.f !== undefined) {
    const r = io.sys.fs.read(io.abs(o.f), io.ctx);
    if (r.error) throw new CmdError(`file: Cannot open \`${o.f}' (${r.error}).`);
    names = [...names, ...r.text.split("\n").filter(Boolean)];
  }
  if (!names.length) throw new CmdError("Usage: file [-bcCdEhikLlNnprsSvzZ0] [--apple] [--extension] [--mime-encoding]\n            [--mime-type] [-e <testname>] [-F <separator>]  [-f <namefile>]\n            [-m <magicfiles>] [-P <parameter=value>] [--exclude-quiet]\n            <file> ...\n       file -C [-m <magicfiles>]\n       file [--help]");
  const sep = o.F ?? ":";
  const width = o.N || o.b ? 0 : Math.max(...names.map((n) => n.length)) + sep.length;
  for (const name of names) {
    const label = o.b ? "" : `${(name + sep).padEnd(width)} `;
    const r = lookup(io, name);
    let desc;
    let mime;
    let charset;
    const fail = r.error || (r.st.type !== "dir" ? io.sys.fs.readError(r.path, io.ctx) : null);
    if (fail) {
      io.out(`${label}cannot open \`${name}' (${fail})\n`);
      continue;
    }
    let text = null;
    if (r.st.type !== "dir") {
      const rd = io.sys.fs.read(r.path, io.ctx);
      text = rd.binary || rd.error ? null : rd.text;
    }
    [desc, mime, charset] = describe(r.path, r.st, text, { z: o.z || o.Z });
    if (o.mimeType) desc = mime;
    else if (o.mimeEncoding) desc = charset;
    else if (o.i) desc = `${mime}; charset=${charset}`;
    io.out(`${label}${desc}${o[0] ? "\0" : "\n"}`);
  }
  return 0;
}

export const DU_COMMANDS = { du, file };
