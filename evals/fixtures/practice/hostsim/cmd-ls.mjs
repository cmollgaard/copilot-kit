// ls and stat.
import { getopt, inodeOf, isoFull, lsTime } from "./cmdutil.mjs";
import { human, dirOf } from "./vfs.mjs";
import { globToRegex } from "./shell.mjs";
import { strftime } from "./text.mjs";
import { allocBytes, fileType, helpVersion, ids, joinPath, linkCount, lookup, modeStr, natCmp, octal, parseBlockSize, q } from "./fsutil.mjs";

const LS_LONG = {
  all: "a", "almost-all": "A", directory: "d", "numeric-uid-gid": "n", "no-group": "G", "human-readable": "h",
  si: "si", reverse: "r", recursive: "R", "classify=?": "F", "file-type": "p", inode: "i", size: "s", "sort=": "sort",
  "time=": "time", "time-style=": "timeStyle", "full-time": "fullTime", "group-directories-first": "gdf",
  "color=?": "color", "colour=?": "color", "block-size=": "blockSize", "ignore=": "I", "hide=": "hide",
  "ignore-backups": "B", "quote-name": "Q", "quoting-style=": "qs", literal: "N", escape: "b", "hide-control-chars": "q",
  "show-control-chars": "scc", "indicator-style=": "indicator", dereference: "L", "dereference-command-line": "H",
  "width=": "w", "tabsize=": "T", context: "Z", author: "author", kibibytes: "k", "format=": "format", zero: "zero",
  "hyperlink=?": "hyper",
};

function absJoin(dir, name) {
  return dir === "/" ? `/${name}` : `${dir}/${name}`;
}

function extOf(name) {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1) : "";
}

function columns(names, width, across) {
  const n = names.length;
  if (!n) return "";
  let layout = null;
  for (let cols = Math.min(n, Math.max(1, Math.floor(width / 3))); cols >= 1; cols--) {
    const rows = Math.ceil(n / cols);
    const used = Math.ceil(n / rows);
    const widths = new Array(used).fill(0);
    names.forEach((s, i) => {
      const c = across ? i % used : Math.floor(i / rows);
      widths[c] = Math.max(widths[c], s.length);
    });
    const total = widths.reduce((a, w) => a + w, 0) + 2 * (used - 1);
    if (total <= width || cols === 1) {
      layout = { rows: across ? Math.ceil(n / used) : rows, used, widths };
      break;
    }
  }
  const lines = [];
  for (let r = 0; r < layout.rows; r++) {
    let line = "";
    for (let c = 0; c < layout.used; c++) {
      const i = across ? r * layout.used + c : c * layout.rows + r;
      if (i >= n) continue;
      line += c < layout.used - 1 ? names[i].padEnd(layout.widths[c] + 2) : names[i];
    }
    lines.push(line.replace(/\s+$/, ""));
  }
  return lines.join("\n") + "\n";
}

export async function ls(args, io) {
  const hv = helpVersion(io, args, "ls", "[OPTION]... [FILE]...", "List information about the FILEs (the current directory by default).");
  if (hv !== null) return hv;
  const { o, all, rest } = getopt("ls", args, "aAdlnogGhrtSXUvRFpisk1CxmcuLHQqNbI:BZw:T:D", LS_LONG, { usageCode: 2 });
  const fs = io.sys.fs;
  const now = io.sys.now();
  const fmt = o.format;
  const long = o.l || o.n || o.o || o.g || o.fullTime || fmt === "long" || fmt === "verbose";
  const commas = !long && (o.m || fmt === "commas");
  const cols = !long && !commas && (o.C || o.x || fmt === "vertical" || fmt === "across");
  const across = o.x || fmt === "across";
  const width = Number(o.w) || 80;
  const sortKey = o.sort ?? (o.U ? "none" : o.S ? "size" : o.t ? "time" : o.X ? "extension" : o.v ? "version" : "name");
  const bs = o.blockSize ? parseBlockSize(o.blockSize) : null;
  if (o.blockSize && !bs) {
    io.err(`ls: invalid --block-size argument ${q(o.blockSize)}\n`);
    return 2;
  }
  const ignores = (all.I || []).map((p) => globToRegex(p, { anchored: true }));
  const hides = o.a || o.A ? [] : (all.hide || []).map((p) => globToRegex(p, { anchored: true }));
  const style = o.fullTime ? "full-iso" : String(o.timeStyle ?? "").replace(/^posix-/, "");
  let status = 0;

  const sizeText = (n) => (o.h ? human(n) : o.si ? human(n, true) : bs ? Math.ceil(n / bs.size) + bs.suffix : String(n));
  const blocksText = (n) => (o.h ? human(n) : o.si ? human(n, true) : bs ? Math.ceil(n / bs.size) + bs.suffix : String(Math.ceil(n / 1024)));
  const timeText = (ms) => {
    if (style === "full-iso") return isoFull(ms);
    if (style === "long-iso") return strftime("%Y-%m-%d %H:%M", ms);
    if (style === "iso") return now - ms < 182 * 86400000 ? strftime("%m-%d %H:%M", ms) : strftime("%Y-%m-%d ", ms);
    if (style.startsWith("+")) return strftime(style.slice(1).split("\n")[0], ms);
    return lsTime(ms, now);
  };
  const decorate = (it) => {
    let s = o.Q || o.qs === "c" ? `"${it.name}"` : it.name;
    if (it.st.type === "dir" && (o.F || o.p || o.indicator === "slash" || o.indicator === "classify")) s += "/";
    else if ((o.F || o.indicator === "classify") && it.st.mode & 0o111) s += "*";
    return s;
  };
  const sortItems = (items) => {
    const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const cmp = {
      none: () => 0,
      name: byName,
      size: (a, b) => b.st.size - a.st.size || byName(a, b),
      time: (a, b) => b.st.mtime - a.st.mtime || byName(a, b),
      extension: (a, b) => (extOf(a.name) < extOf(b.name) ? -1 : extOf(a.name) > extOf(b.name) ? 1 : byName(a, b)),
      version: (a, b) => natCmp(a.name, b.name),
      width: (a, b) => a.name.length - b.name.length || byName(a, b),
    }[sortKey] ?? byName;
    let out = [...items].sort(cmp);
    if (o.r && sortKey !== "none") out.reverse();
    if (o.gdf) out = [...out.filter((i) => i.st.type === "dir"), ...out.filter((i) => i.st.type !== "dir")];
    return out;
  };
  const render = (items, withTotal) => {
    let text = "";
    if (withTotal && (long || o.s)) text += `total ${blocksText(items.reduce((n, it) => n + allocBytes(it.st), 0))}\n`;
    if (!items.length) return text;
    if (long) {
      const rows = items.map((it) => {
        const { uid, gid } = ids(io, it.st);
        const r = [];
        if (o.i) r.push(String(inodeOf(it.path)));
        if (o.s) r.push(blocksText(allocBytes(it.st)));
        r.push(modeStr(it.st), String(linkCount(fs, it.path, it.st)));
        if (!o.g) r.push(o.n ? String(uid) : it.st.owner);
        if (!o.o && !o.G) r.push(o.n ? String(gid) : it.st.group);
        r.push(sizeText(it.st.size), timeText(it.st.mtime), decorate(it));
        return r;
      });
      const sizeCol = rows[0].length - 3;
      const widths = [];
      for (const r of rows) r.forEach((c, i) => (widths[i] = Math.max(widths[i] ?? 0, c.length)));
      const modeCol = (o.i ? 1 : 0) + (o.s ? 1 : 0);
      for (const r of rows) {
        text += r
          .map((c, i) => {
            if (i === r.length - 1) return c;
            if (i === r.length - 2) return c;
            const isRight = i < modeCol || i === modeCol + 1 || i === sizeCol;
            return isRight ? c.padStart(widths[i]) : i === modeCol ? c : c.padEnd(widths[i]);
          })
          .join(" ");
        text += "\n";
      }
      return text;
    }
    const prefix = (it) => {
      let p = "";
      if (o.i) p += String(inodeOf(it.path)) + " ";
      if (o.s) p += blocksText(allocBytes(it.st)).padStart(4) + " ";
      return p;
    };
    const names = items.map((it) => prefix(it) + decorate(it));
    if (commas) {
      let line = "";
      const lines = [];
      names.forEach((s, i) => {
        const piece = s + (i < names.length - 1 ? "," : "");
        if (line && line.length + 1 + piece.length > width) {
          lines.push(line);
          line = piece;
        } else line = line ? `${line} ${piece}` : piece;
      });
      if (line) lines.push(line);
      return text + lines.join("\n") + "\n";
    }
    if (cols) return text + columns(names, width, across);
    return text + names.join("\n") + "\n";
  };

  const operands = rest.length ? rest : ["."];
  const files = [];
  const dirs = [];
  for (const name of operands) {
    const r = lookup(io, name);
    if (r.error) {
      io.err(`ls: cannot access ${q(name)}: ${r.error}\n`);
      status = 2;
      continue;
    }
    const item = { name, path: r.path, st: r.st };
    if (r.st.type === "dir" && !o.d) dirs.push(item);
    else files.push(item);
  }
  let out = "";
  let first = true;
  if (files.length) {
    out += render(sortItems(files), false);
    first = false;
  }
  const showHeader = o.R || files.length > 0 || operands.length > 1;
  const stack = sortItems(dirs)
    .reverse()
    .map((d) => ({ ...d, operand: true }));
  while (stack.length) {
    const d = stack.pop();
    const denied = fs.readError(d.path, io.ctx);
    if (denied) {
      io.out(out);
      out = "";
      io.err(`ls: cannot open directory ${q(d.name)}: ${denied}\n`);
      status = Math.max(status, d.operand ? 2 : 1);
      continue;
    }
    if (!first) out += "\n";
    first = false;
    if (showHeader) out += `${d.name}:\n`;
    let items = fs
      .children(d.path)
      .filter((n) => o.a || o.A || !n.startsWith("."))
      .filter((n) => !(o.B && n.endsWith("~")))
      .filter((n) => !ignores.some((re) => re.test(n)) && !hides.some((re) => re.test(n)))
      .map((n) => ({ name: n, path: absJoin(d.path, n), st: fs.stat(absJoin(d.path, n)) }));
    if (o.a) items = [{ name: ".", path: d.path, st: fs.stat(d.path) }, { name: "..", path: dirOf(d.path), st: fs.stat(dirOf(d.path)) }, ...items];
    const sorted = sortItems(items);
    out += render(sorted, true);
    if (o.R) {
      const subs = sorted.filter((it) => it.st.type === "dir" && it.name !== "." && it.name !== "..");
      for (const s of subs.reverse()) stack.push({ name: joinPath(d.name, s.name), path: s.path, st: s.st, operand: false });
    }
    if (out.length > 65536) {
      io.out(out);
      out = "";
    }
  }
  io.out(out);
  return status;
}

function mountDev(io, path) {
  const mounts = io.sys.host.mounts || [];
  const m = io.sys.fs.mountFor(path);
  const idx = Math.max(0, mounts.indexOf(m));
  const [maj, min] = String(m?.dev ?? `252,${idx * 16 + 1}`).split(",").map(Number);
  return { maj, min, mount: m };
}

function statName(name) {
  return /[\s'"\\$`*?[\]]/.test(name) ? q(name) : name;
}

function directive(io, c, mod, name, path, st) {
  const { uid, gid } = ids(io, st);
  const { maj, min, mount } = mountDev(io, path);
  const e = st.entry;
  const atime = e.a ?? st.mtime;
  const ctime = e.ct ?? st.mtime;
  if (mod === "H") return String(maj);
  if (mod === "L") return String(min);
  switch (c) {
    case "a": return (st.mode & 0o7777).toString(8);
    case "A": return modeStr(st);
    case "b": return String(allocBytes(st) / 512);
    case "B": return "512";
    case "d": return String(maj * 256 + min);
    case "D": return (maj * 256 + min).toString(16);
    case "f": return ((st.type === "dir" ? 0o40000 : 0o100000) | st.mode).toString(16);
    case "F": return fileType(st);
    case "g": return String(gid);
    case "G": return st.group;
    case "h": return String(linkCount(io.sys.fs, path, st));
    case "i": return String(inodeOf(path));
    case "m": return mount?.mount ?? "/";
    case "n": return name;
    case "N": return q(name);
    case "o": return "4096";
    case "s": return String(st.size);
    case "t": case "T": return "0";
    case "u": return String(uid);
    case "U": return st.owner;
    case "w": return "-";
    case "W": return "0";
    case "x": return isoFull(atime);
    case "X": return String(Math.floor(atime / 1000));
    case "y": return isoFull(st.mtime);
    case "Y": return String(Math.floor(st.mtime / 1000));
    case "z": return isoFull(ctime);
    case "Z": return String(Math.floor(ctime / 1000));
    case "C": return "?";
    default: return null;
  }
}

function fsDirective(io, c, name, path) {
  const fs = io.sys.fs;
  const m = fs.mountFor(path) ?? { mount: "/", size: 100 * 2 ** 30 };
  const free = fs.free(m);
  const avail = Math.max(0, free - (m.reserved ?? 0));
  const inodes = Math.floor(m.size / 16384);
  switch (c) {
    case "a": return String(Math.floor(avail / 4096));
    case "b": return String(Math.floor(m.size / 4096));
    case "c": return String(inodes);
    case "d": return String(inodes - 40000);
    case "f": return String(Math.floor(free / 4096));
    case "i": return (0x2f8a1c3b + m.mount.length * 977).toString(16) + "9e7d6a54";
    case "l": return "255";
    case "n": return name;
    case "s": case "S": return "4096";
    case "t": return (m.fstype === "xfs" ? 0x58465342 : 0xef53).toString(16);
    case "T": return m.fstype === "xfs" ? "xfs" : "ext2/ext3";
    default: return null;
  }
}

function escapes(s) {
  return s.replace(/\\(0[0-7]{0,3}|x[0-9a-fA-F]{1,2}|.)/g, (m, x) => {
    const map = { n: "\n", t: "\t", "\\": "\\", '"': '"', a: "\x07", b: "\b", f: "\f", r: "\r", v: "\v", e: "\x1b" };
    if (map[x] !== undefined) return map[x];
    if (x[0] === "0") return String.fromCharCode(parseInt(x, 8) || 0);
    if (x[0] === "x") return String.fromCharCode(parseInt(x.slice(1), 16));
    return m;
  });
}

function format(fmt, get) {
  return fmt.replace(/%([-#+ 0']*)(\d*)(?:\.(\d+))?([HL]?)([a-zA-Z%])/g, (m, flags, w, prec, mod, c) => {
    if (c === "%") return "%";
    let v = get(c, mod);
    if (v === null) return m;
    if (flags.includes("#") && c === "a") v = "0" + v;
    if (prec !== undefined) v = /^\d+$/.test(v) ? v.padStart(Number(prec), "0") : v.slice(0, Number(prec));
    if (w) v = flags.includes("-") ? v.padEnd(Number(w)) : flags.includes("0") && /^\d+$/.test(v) ? v.padStart(Number(w), "0") : v.padStart(Number(w));
    return v;
  });
}

const STAT_DEFAULT = "  File: %N\n  Size: %-10s\tBlocks: %-10b IO Block: %-6o %F\nDevice: %Hd,%Ld\tInode: %-11i Links: %h\nAccess: (%04a/%10.10A)  Uid: (%5u/%8U)   Gid: (%5g/%8G)\nAccess: %x\nModify: %y\nChange: %z\n Birth: %w\n";
const STAT_FS_DEFAULT = '  File: "%n"\n    ID: %-8i Namelen: %-7l Type: %T\nBlock size: %-10s Fundamental block size: %S\nBlocks: Total: %-10b Free: %-10f Available: %a\nInodes: Total: %-10c Free: %d\n';

export async function stat(args, io) {
  const hv = helpVersion(io, args, "stat", "[OPTION]... FILE...", "Display file or file system status.");
  if (hv !== null) return hv;
  const { o, rest } = getopt("stat", args, "c:fLt", { "format=": "c", "printf=": "printf", "file-system": "f", dereference: "L", terse: "t", "cached=": "cached" });
  if (!rest.length) {
    io.err("stat: missing operand\nTry 'stat --help' for more information.\n");
    return 1;
  }
  let status = 0;
  for (const name of rest) {
    const r = lookup(io, name);
    if (r.error) {
      io.err(o.f ? `stat: cannot read file system information for ${q(name)}: ${r.error}\n` : `stat: cannot statx ${q(name)}: ${r.error}\n`);
      status = 1;
      continue;
    }
    if (o.f) {
      const fmt = o.printf !== undefined ? escapes(o.printf) : o.c !== undefined ? o.c + "\n" : o.t ? "%n %i %l %t %s %S %b %f %a %c %d\n" : STAT_FS_DEFAULT;
      io.out(format(fmt, (c) => fsDirective(io, c, name, r.path)));
      continue;
    }
    const fmt = o.printf !== undefined ? escapes(o.printf) : o.c !== undefined ? o.c + "\n" : o.t ? "%n %s %b %f %u %g %D %i %h %t %T %X %Y %Z %W %o\n" : STAT_DEFAULT;
    io.out(format(fmt, (c, mod) => (c === "N" && fmt === STAT_DEFAULT ? statName(name) : directive(io, c, mod, name, r.path, r.st))));
  }
  return status;
}

export const LS_COMMANDS = { ls, dir: ls, vdir: (a, io) => ls(["-l", ...a], io), stat };
