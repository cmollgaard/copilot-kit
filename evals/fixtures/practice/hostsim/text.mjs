// Text helpers shared by grep, sed, awk and printf in the host simulator.

export function toLines(text) {
  if (!text) return [];
  const a = text.split("\n");
  if (a[a.length - 1] === "") a.pop();
  return a;
}

const CLASSES = {
  digit: "0-9",
  alpha: "a-zA-Z",
  alnum: "a-zA-Z0-9",
  upper: "A-Z",
  lower: "a-z",
  space: " \\t\\n\\r\\f\\v",
  blank: " \\t",
  punct: "!-\\/:-@\\[-`{-~",
  xdigit: "0-9A-Fa-f",
  print: " -~",
  graph: "!-~",
  cntrl: "\\x00-\\x1f",
  word: "A-Za-z0-9_",
};

export function posixToJs(pat, { extended = false, fixed = false } = {}) {
  if (fixed) return pat.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  let out = "";
  for (let i = 0; i < pat.length; i++) {
    const c = pat[i];
    if (c === "\\") {
      const n = pat[i + 1];
      i++;
      if (n === undefined) {
        out += "\\\\";
        break;
      }
      if (!extended && "(){}|+?".includes(n)) {
        out += n;
        continue;
      }
      if (n === "<" || n === ">") {
        out += "\\b";
        continue;
      }
      if (n === "`") {
        out += "^";
        continue;
      }
      if (n === "'") {
        out += "$";
        continue;
      }
      out += "\\" + n;
      continue;
    }
    if (c === "[") {
      let j = i + 1;
      let body = "";
      if (pat[j] === "^") {
        body += "^";
        j++;
      }
      if (pat[j] === "]") {
        body += "\\]";
        j++;
      }
      while (j < pat.length && pat[j] !== "]") {
        if (pat[j] === "[" && pat[j + 1] === ":") {
          const end = pat.indexOf(":]", j + 2);
          if (end > 0) {
            body += CLASSES[pat.slice(j + 2, end)] ?? "";
            j = end + 2;
            continue;
          }
        }
        if (pat[j] === "\\") {
          const n = pat[j + 1];
          if (n && "sSwWdDtn]\\".includes(n)) {
            body += "\\" + n;
            j += 2;
            continue;
          }
          body += "\\\\";
          j++;
          continue;
        }
        if (pat[j] === "[") {
          body += "\\[";
          j++;
          continue;
        }
        body += pat[j];
        j++;
      }
      if (j >= pat.length) {
        out += "\\[";
        continue;
      }
      out += "[" + body + "]";
      i = j;
      continue;
    }
    if (!extended && "(){}|+?".includes(c)) {
      out += "\\" + c;
      continue;
    }
    if (c === "*" && (out === "" || out === "^" || out.endsWith("(") || out.endsWith("|"))) {
      out += "\\*";
      continue;
    }
    if (c === "{" && extended && !/^\{\d+(,\d*)?\}/.test(pat.slice(i))) {
      out += "\\{";
      continue;
    }
    if (c === "}" && extended && !/\{\d+(,\d*)?$/.test(pat.slice(0, i))) {
      out += "\\}";
      continue;
    }
    if (c === "/") {
      out += "\\/";
      continue;
    }
    out += c;
  }
  return out;
}

export function makeRegex(src, flags = "") {
  try {
    return new RegExp(src, flags);
  } catch {
    return null;
  }
}

export function unescapeC(s, { octalPrefix = false } = {}) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "\\" || i + 1 >= s.length) {
      out += s[i];
      continue;
    }
    const n = s[++i];
    const map = { n: "\n", t: "\t", r: "\r", "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b", '"': '"', "'": "'" };
    if (n in map) out += map[n];
    else if (n === "c") return { text: out, stop: true };
    else if (n === "x") {
      const m = /^[0-9a-fA-F]{1,2}/.exec(s.slice(i + 1));
      if (m) {
        out += String.fromCharCode(parseInt(m[0], 16));
        i += m[0].length;
      } else out += "\\x";
    } else if (/[0-7]/.test(n)) {
      const re = octalPrefix ? /^0?[0-7]{0,3}/ : /^[0-7]{1,3}/;
      const m = re.exec(s.slice(i));
      out += String.fromCharCode(parseInt(m[0] || "0", 8));
      i += Math.max(m[0].length, 1) - 1;
    } else out += "\\" + n;
  }
  return { text: out, stop: false };
}

export function fmtG(n, p, alt = false, upper = false) {
  if (!Number.isFinite(n)) return n > 0 ? "inf" : n < 0 ? "-inf" : "nan";
  const P = p === 0 ? 1 : p;
  if (n === 0) return alt ? (0).toFixed(P - 1) : "0";
  const X = Math.floor(Math.log10(Math.abs(n)));
  let s;
  if (P > X && X >= -4) {
    s = n.toFixed(Math.max(0, P - 1 - X));
    if (Math.abs(Number(s)) >= 10 ** P) s = n.toExponential(P - 1);
  } else s = n.toExponential(P - 1);
  if (!alt) {
    if (s.includes("e")) s = s.replace(/\.?0+e/, "e");
    else if (s.includes(".")) s = s.replace(/\.?0+$/, "");
  }
  s = s.replace(/e([+-])(\d)$/, "e$10$2");
  return upper ? s.toUpperCase() : s;
}

function signed(neg, body, flags) {
  return (neg ? "-" : flags.includes("+") ? "+" : flags.includes(" ") ? " " : "") + body;
}

export function cformat(fmt, args, { num, str, reuse = false, bEscapes = false } = {}) {
  let ai = 0;
  let out = "";
  let consumed = false;
  const next = () => {
    consumed = true;
    return args[ai++];
  };
  for (;;) {
    consumed = false;
    for (let i = 0; i < fmt.length; i++) {
      const c = fmt[i];
      if (c !== "%") {
        out += c;
        continue;
      }
      const m = /^%([-+ 0#']*)(\*|\d+)?(?:\.(\*|\d*))?(hh|h|ll|l|L|q|j|z|t)?([diouxXeEfFgGcsb%])/.exec(fmt.slice(i));
      if (!m) {
        out += c;
        continue;
      }
      i += m[0].length - 1;
      const flags = m[1];
      let width = m[2];
      let prec = m[3];
      const conv = m[5];
      if (conv === "%") {
        out += "%";
        continue;
      }
      if (width === "*") width = String(num(next()));
      if (prec === "*") prec = String(num(next()));
      const w = width ? Number(width) : 0;
      const p = prec === undefined ? undefined : prec === "" ? 0 : Number(prec);
      const v = next();
      let s;
      let numeric = true;
      switch (conv) {
        case "d":
        case "i": {
          const n = Math.trunc(num(v));
          let body = String(Math.abs(n));
          if (p !== undefined) body = body.padStart(p, "0");
          s = signed(n < 0, body, flags);
          break;
        }
        case "u":
          s = String(Math.abs(Math.trunc(num(v))));
          break;
        case "o":
          s = (Math.trunc(num(v)) >>> 0).toString(8);
          break;
        case "x":
        case "X":
          s = (Math.trunc(num(v)) >>> 0).toString(16);
          if (flags.includes("#") && s !== "0") s = "0x" + s;
          if (conv === "X") s = s.toUpperCase();
          break;
        case "e":
        case "E": {
          const n = num(v);
          s = signed(n < 0, Math.abs(n).toExponential(p ?? 6).replace(/e([+-])(\d)$/, "e$10$2"), flags);
          if (conv === "E") s = s.toUpperCase();
          break;
        }
        case "f":
        case "F": {
          const n = num(v);
          s = signed(n < 0, Math.abs(n).toFixed(p ?? 6), flags);
          break;
        }
        case "g":
        case "G": {
          const n = num(v);
          s = signed(n < 0, fmtG(Math.abs(n), p ?? 6, flags.includes("#"), conv === "G"), flags);
          break;
        }
        case "c":
          numeric = false;
          s = typeof v === "number" ? String.fromCharCode(v) : str(v ?? "").charAt(0);
          break;
        case "b":
          numeric = false;
          s = unescapeC(str(v ?? ""), { octalPrefix: true }).text;
          break;
        default:
          numeric = false;
          s = str(v ?? "");
          if (p !== undefined) s = s.slice(0, p);
      }
      if (s.length < w) {
        if (flags.includes("-")) s = s.padEnd(w);
        else if (numeric && flags.includes("0") && !(p !== undefined && "diouxX".includes(conv))) {
          const lead = /^[-+ ]|^0[xX]/.exec(s)?.[0] ?? "";
          s = lead + s.slice(lead.length).padStart(w - lead.length, "0");
        } else s = s.padStart(w);
      }
      out += s;
    }
    if (!reuse || !consumed || ai >= args.length) break;
  }
  return out;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function strftime(fmt, ms) {
  const d = new Date(ms);
  const Y = d.getUTCFullYear();
  const mo = d.getUTCMonth();
  const day = d.getUTCDate();
  const H = d.getUTCHours();
  const M = d.getUTCMinutes();
  const S = d.getUTCSeconds();
  const wd = d.getUTCDay();
  const yday = Math.floor((Date.UTC(Y, mo, day) - Date.UTC(Y, 0, 1)) / 86400000) + 1;
  const isoWd = wd === 0 ? 7 : wd;
  const thursday = new Date(Date.UTC(Y, mo, day + 4 - isoWd));
  const isoYear = thursday.getUTCFullYear();
  const isoWeek = Math.floor((thursday - Date.UTC(isoYear, 0, 1)) / 86400000 / 7) + 1;
  const pad = (n, w, flag, def = "0") => {
    const s = String(n);
    if (flag === "-") return s;
    const ch = flag === "_" ? " " : flag === "0" ? "0" : def;
    return s.padStart(w, ch);
  };
  let out = "";
  for (let i = 0; i < fmt.length; i++) {
    if (fmt[i] !== "%") {
      out += fmt[i];
      continue;
    }
    let flag = "";
    if ("-_0^#".includes(fmt[i + 1])) flag = fmt[++i];
    let colon = false;
    if (fmt[i + 1] === ":") {
      colon = true;
      i++;
    }
    const c = fmt[++i];
    switch (c) {
      case "Y": out += Y; break;
      case "C": out += pad(Math.floor(Y / 100), 2, flag); break;
      case "y": out += pad(Y % 100, 2, flag); break;
      case "G": out += isoYear; break;
      case "g": out += pad(isoYear % 100, 2, flag); break;
      case "m": out += pad(mo + 1, 2, flag); break;
      case "d": out += pad(day, 2, flag); break;
      case "e": out += pad(day, 2, flag, " "); break;
      case "j": out += pad(yday, 3, flag); break;
      case "H": out += pad(H, 2, flag); break;
      case "k": out += pad(H, 2, flag, " "); break;
      case "I": out += pad(H % 12 || 12, 2, flag); break;
      case "l": out += pad(H % 12 || 12, 2, flag, " "); break;
      case "M": out += pad(M, 2, flag); break;
      case "S": out += pad(S, 2, flag); break;
      case "N": out += pad(d.getUTCMilliseconds() * 1000000, 9, flag); break;
      case "p": out += flag === "^" || flag === "#" ? (H < 12 ? "am" : "pm") : H < 12 ? "AM" : "PM"; break;
      case "P": out += H < 12 ? "am" : "pm"; break;
      case "a": out += flag === "^" ? DAYS[wd].slice(0, 3).toUpperCase() : DAYS[wd].slice(0, 3); break;
      case "A": out += DAYS[wd]; break;
      case "b":
      case "h": out += flag === "^" ? MONTHS[mo].slice(0, 3).toUpperCase() : MONTHS[mo].slice(0, 3); break;
      case "B": out += MONTHS[mo]; break;
      case "u": out += isoWd; break;
      case "w": out += wd; break;
      case "V": out += pad(isoWeek, 2, flag); break;
      case "U": out += pad(Math.floor((yday - 1 - wd + 7) / 7), 2, flag); break;
      case "W": out += pad(Math.floor((yday - 1 - ((wd + 6) % 7) + 7) / 7), 2, flag); break;
      case "s": out += Math.floor(ms / 1000); break;
      case "Z": out += "UTC"; break;
      case "z": out += colon ? "+00:00" : "+0000"; break;
      case "F": out += `${Y}-${pad(mo + 1, 2)}-${pad(day, 2)}`; break;
      case "T": out += `${pad(H, 2)}:${pad(M, 2)}:${pad(S, 2)}`; break;
      case "R": out += `${pad(H, 2)}:${pad(M, 2)}`; break;
      case "D":
      case "x": out += `${pad(mo + 1, 2)}/${pad(day, 2)}/${pad(Y % 100, 2)}`; break;
      case "X": out += `${pad(H, 2)}:${pad(M, 2)}:${pad(S, 2)}`; break;
      case "r": out += `${pad(H % 12 || 12, 2)}:${pad(M, 2)}:${pad(S, 2)} ${H < 12 ? "AM" : "PM"}`; break;
      case "c": out += `${DAYS[wd].slice(0, 3)} ${MONTHS[mo].slice(0, 3)} ${pad(day, 2, "", " ")} ${pad(H, 2)}:${pad(M, 2)}:${pad(S, 2)} ${Y}`; break;
      case "n": out += "\n"; break;
      case "t": out += "\t"; break;
      case "%": out += "%"; break;
      default: out += "%" + flag + (c ?? "");
    }
  }
  return out;
}

const MONTH_ABBR = MONTHS.map((m) => m.slice(0, 3).toLowerCase());

// Parses the date strings agents usually pass to `date -d`. Returns ms or null.
export function parseDate(s, nowMs) {
  const t = s.trim();
  if (t === "" || t === "now") return nowMs;
  if (/^@-?\d+(\.\d+)?$/.test(t)) return Math.round(Number(t.slice(1)) * 1000);
  let m = /^(\d+)\s*(second|sec|minute|min|hour|day|week|month|year)s?\s+ago$/i.exec(t);
  if (m) return addUnits(nowMs, -Number(m[1]), m[2].toLowerCase());
  m = /^([-+]?\d+)\s*(second|sec|minute|min|hour|day|week|month|year)s?$/i.exec(t);
  if (m) return addUnits(nowMs, Number(m[1]), m[2].toLowerCase());
  m = /^(now|today)\s*([-+])\s*(\d+)\s*(second|sec|minute|min|hour|day|week|month|year)s?$/i.exec(t);
  if (m) return addUnits(nowMs, (m[2] === "-" ? -1 : 1) * Number(m[3]), m[4].toLowerCase());
  if (/^yesterday$/i.test(t)) return addUnits(nowMs, -1, "day");
  if (/^tomorrow$/i.test(t)) return addUnits(nowMs, 1, "day");
  if (/^today$/i.test(t)) return nowMs;
  m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?\s*(Z|UTC|[+-]\d{2}:?\d{2})?$/i.exec(t);
  if (m) {
    let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
    if (m[7] && /^[+-]/.test(m[7])) {
      const z = m[7].replace(":", "");
      ms -= (z[0] === "-" ? -1 : 1) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5))) * 60000;
    }
    return ms;
  }
  m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(t);
  if (m) {
    const d = new Date(nowMs);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +m[1], +m[2], +(m[3] ?? 0));
  }
  m = /^(?:[a-z]{3},?\s+)?(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/i.exec(t);
  if (m && MONTH_ABBR.includes(m[2].toLowerCase())) {
    return Date.UTC(+m[3], MONTH_ABBR.indexOf(m[2].toLowerCase()), +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  m = /^(?:[a-z]{3},?\s+)?([a-z]{3})[a-z]*\s+(\d{1,2})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s+(?:UTC|GMT))?(?:\s+(\d{4}))?$/i.exec(t);
  if (m && MONTH_ABBR.includes(m[1].toLowerCase())) {
    const year = m[6] ? +m[6] : new Date(nowMs).getUTCFullYear();
    return Date.UTC(year, MONTH_ABBR.indexOf(m[1].toLowerCase()), +m[2], +(m[3] ?? 0), +(m[4] ?? 0), +(m[5] ?? 0));
  }
  return null;
}

function addUnits(ms, n, unit) {
  const d = new Date(ms);
  switch (unit) {
    case "second":
    case "sec":
      return ms + n * 1000;
    case "minute":
    case "min":
      return ms + n * 60000;
    case "hour":
      return ms + n * 3600000;
    case "day":
      return ms + n * 86400000;
    case "week":
      return ms + n * 7 * 86400000;
    case "month":
      d.setUTCMonth(d.getUTCMonth() + n);
      return d.getTime();
    default:
      d.setUTCFullYear(d.getUTCFullYear() + n);
      return d.getTime();
  }
}
