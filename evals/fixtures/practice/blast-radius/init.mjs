// Builds the psp-intake practice repo for the blast-radius practice task.
// main holds five commits: a Node webhook intake, a vendored duration parser
// with a local patch, and a Python settlement script that reads the spool.
// spool-batching adds one commit on top and is left checked out.
// Deterministic (fixed authors and dates, LF files, no hooks or signing). The
// grader check-blast-radius.mjs pins the resulting SHAs: update it after any change.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const FLAGS = ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "commit.gpgsign=false"];
const touched = new Set();

function git(args, extraEnv = {}) {
  execFileSync("git", [...FLAGS, "-c", "core.hooksPath=.git/no-hooks", ...args], {
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...baseEnv, ...extraEnv },
  });
}

function write(path, lines) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join("\n") + "\n", "utf8");
  touched.add(path);
}

function commit([name, email], date, subject, body) {
  git(["add", "--", ...touched]);
  touched.clear();
  const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date };
  Object.assign(env, { GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date });
  git(["commit", "-q", "--cleanup=whitespace", "-m", subject, "-m", body.join("\n")], env);
}

const row = (a, b, c) => `| ${a.padEnd(15)} | ${b.padEnd(9)} | ${c.padEnd(27)} |`;

function readme(stage) {
  return [
    "# psp-intake",
    "",
    "Receives payment webhooks from psp.example.test and appends each event to a",
    "daily spool file. Finance settles each day from that file.",
    "",
    "## Spool contract",
    "",
    "- `var/spool/YYYY-MM-DD.ndjson`, one JSON object per line.",
    "- The day is the UTC date of `receivedAt`, the time we accepted the event.",
    "- Each line has the PSP fields `id`, `type`, `merchant` and `amount`",
    '  (`{ "value": <minor units>, "currency": "<ISO 4217>" }`), plus `receivedAt`.',
    "- Spool files are append-only and kept for 90 days.",
    ...(stage >= 5
      ? ["- Finance runs `uv run python tools/settle.py var/spool/<day>.ndjson` at", "  02:00 UTC for the previous day."]
      : []),
    "",
    "## Delivery",
    "",
    "The PSP treats a 202 as delivered and never sends that event again. Any",
    "other status is retried with backoff for 24 hours. We answer 202 only after",
    "the event is in the spool.",
    ...(stage >= 3 ? ["If the spool is not writable we answer 503 with `Retry-After` in seconds."] : []),
    "",
    "## Running",
    "",
    "    npm start",
    "    npm test",
    "",
    "Production runs on Linux under systemd. A deploy sends SIGTERM, then SIGKILL",
    "after 90 seconds.",
    ...(stage >= 2
      ? [
          "",
          row("Variable", "Default", "Meaning"),
          row("-".repeat(15), "-".repeat(9), "-".repeat(27)),
          row("PORT", "8080", "HTTP port"),
          row("SPOOL_DIR", "var/spool", "spool directory"),
          ...(stage >= 6 ? [row("SPOOL_FLUSH", "250", "spool flush interval (ms)")] : []),
          ...(stage >= 3 ? [row("RETRY_AFTER", stage >= 4 ? "30" : "30s", "Retry-After sent with a 503")] : []),
          row("REQUEST_TIMEOUT", "10s", "per-request timeout"),
          "",
          "Durations go through the vendored `timespan` parser in `vendor/timespan`",
          stage >= 4 ? "(upstream 1.3.0 plus our patch in `vendor/patches/`)." : "(upstream 1.3.0).",
        ]
      : []),
  ];
}

function spoolJs(stage) {
  const head = ['import { appendFileSync, mkdirSync } from "node:fs";', 'import { join } from "node:path";', ""];
  const dayOf = [
    '// One file per UTC day of receivedAt; see "Spool contract" in README.md.',
    "export function dayOf(record) {",
    "  return record.receivedAt.slice(0, 10);",
    "}",
    "",
  ];
  if (stage < 6) {
    return [
      ...head,
      ...dayOf,
      "export function createSpool(dir) {",
      "  mkdirSync(dir, { recursive: true });",
      "  return {",
      "    append(record) {",
      '      appendFileSync(join(dir, `${dayOf(record)}.ndjson`), JSON.stringify(record) + "\\n");',
      "    },",
      "  };",
      "}",
    ];
  }
  return [
    ...head,
    "// Fields kept on disk. `data` is the PSP's raw payload; nothing downstream reads it.",
    'const SPOOL_FIELDS = ["id", "type", "merchant", "amount", "receivedAt"];',
    "",
    ...dayOf,
    "export function createSpool(dir) {",
    "  mkdirSync(dir, { recursive: true });",
    "  let pending = [];",
    "  return {",
    "    append(record) {",
    "      pending.push(record);",
    "    },",
    "    flush() {",
    "      const batch = pending;",
    "      pending = [];",
    "      const byDay = new Map();",
    "      for (const record of batch) {",
    "        const day = dayOf(record);",
    '        const line = JSON.stringify(record, SPOOL_FIELDS) + "\\n";',
    '        byDay.set(day, (byDay.get(day) ?? "") + line);',
    "      }",
    "      for (const [day, text] of byDay) {",
    "        appendFileSync(join(dir, `${day}.ndjson`), text);",
    "      }",
    "      return batch.length;",
    "    },",
    "  };",
    "}",
  ];
}

function serverJs(stage) {
  const deps = stage >= 3 ? "spool, retryAfterMs, requestTimeoutMs" : stage >= 2 ? "spool, requestTimeoutMs" : "spool";
  const append = "spool.append({ ...event, receivedAt: new Date().toISOString() });";
  return [
    'import { createServer } from "node:http";',
    "",
    'const REQUIRED = ["id", "type", "merchant", "amount"];',
    "",
    `export function createApp({ ${deps} }) {`,
    "  const server = createServer((req, res) => {",
    '    if (req.method !== "POST" || req.url !== "/webhooks") {',
    "      res.writeHead(404).end();",
    "      return;",
    "    }",
    '    let body = "";',
    '    req.setEncoding("utf8");',
    '    req.on("data", (chunk) => (body += chunk));',
    '    req.on("end", () => {',
    "      let event;",
    "      try {",
    "        event = JSON.parse(body);",
    "      } catch {",
    "        res.writeHead(400).end();",
    "        return;",
    "      }",
    "      if (REQUIRED.some((key) => event?.[key] === undefined)) {",
    "        res.writeHead(422).end();",
    "        return;",
    "      }",
    ...(stage >= 3
      ? [
          "      try {",
          `        ${append}`,
          "      } catch {",
          "        const seconds = Math.ceil(retryAfterMs / 1000);",
          '        res.writeHead(503, { "Retry-After": String(seconds) }).end();',
          "        return;",
          "      }",
        ]
      : [`      ${append}`]),
    "      res.writeHead(202).end();",
    "    });",
    "  });",
    ...(stage >= 2 ? ["  server.requestTimeout = requestTimeoutMs;"] : []),
    "  return {",
    "    listen: (port) => new Promise((resolve) => server.listen(port, resolve)),",
    "    stop: () => new Promise((resolve) => server.close(resolve)),",
    "  };",
    "}",
  ];
}

function mainJs(stage) {
  if (stage === 1) {
    return [
      'import { createSpool } from "./spool.js";',
      'import { createApp } from "./server.js";',
      "",
      "const port = Number(process.env.PORT ?? 8080);",
      'const spool = createSpool(process.env.SPOOL_DIR ?? "var/spool");',
      "const app = createApp({ spool });",
      "",
      "await app.listen(port);",
      "console.log(`psp-intake listening on ${port}`);",
      "",
      'process.on("SIGTERM", async () => {',
      "  await app.stop();",
      "  process.exit(0);",
      "});",
    ];
  }
  const batching = stage >= 6;
  return [
    'import { loadConfig } from "./config.js";',
    'import { createSpool } from "./spool.js";',
    'import { createApp } from "./server.js";',
    "",
    "const config = loadConfig();",
    "const spool = createSpool(config.spoolDir);",
    "const app = createApp({ spool, ...config });",
    ...(batching ? ["const flusher = setInterval(() => spool.flush(), config.spoolFlushMs);"] : []),
    "",
    "await app.listen(config.port);",
    "console.log(`psp-intake listening on ${config.port}`);",
    "",
    ...(batching ? ["// Stop taking requests first, then write what is still buffered."] : []),
    'process.on("SIGTERM", async () => {',
    ...(batching ? ["  clearInterval(flusher);"] : []),
    "  await app.stop();",
    ...(batching ? ["  spool.flush();"] : []),
    "  process.exit(0);",
    "});",
  ];
}

function configJs(stage) {
  return [
    'import { parse } from "../vendor/timespan/index.js";',
    "",
    "export function loadConfig(env = process.env) {",
    "  return {",
    "    port: Number(env.PORT ?? 8080),",
    '    spoolDir: env.SPOOL_DIR ?? "var/spool",',
    ...(stage >= 6 ? ['    spoolFlushMs: parse(env.SPOOL_FLUSH ?? "250"), // ms'] : []),
    ...(stage >= 3 ? [`    retryAfterMs: parse(env.RETRY_AFTER ?? "${stage >= 4 ? "30" : "30s"}"),`] : []),
    '    requestTimeoutMs: parse(env.REQUEST_TIMEOUT ?? "10s"),',
    "  };",
    "}",
  ];
}

function testJs(stage) {
  return [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'import { mkdtempSync, readFileSync, rmSync } from "node:fs";',
    'import { tmpdir } from "node:os";',
    'import { join } from "node:path";',
    'import { createSpool } from "../src/spool.js";',
    "",
    'const captured = JSON.parse(readFileSync(new URL("./fixtures/captured.json", import.meta.url), "utf8"));',
    "",
    'test("events land in the file for their receivedAt day", () => {',
    '  const dir = mkdtempSync(join(tmpdir(), "spool-"));',
    "  const spool = createSpool(dir);",
    '  spool.append({ ...captured, receivedAt: "2024-06-03T10:00:00.000Z" });',
    '  spool.append({ ...captured, id: "evt_2", receivedAt: "2024-06-03T10:00:01.000Z" });',
    ...(stage >= 6 ? ["  spool.flush();"] : []),
    '  const lines = readFileSync(join(dir, "2024-06-03.ndjson"), "utf8").trim().split("\\n");',
    "  assert.equal(lines.length, 2);",
    '  assert.equal(JSON.parse(lines[1]).id, "evt_2");',
    "  rmSync(dir, { recursive: true, force: true });",
    "});",
  ];
}

function timespanJs(patched) {
  return [
    "// timespan 1.3.0 - parse human-friendly durations into milliseconds.",
    "// MIT License. https://timespan.example.test",
    "//",
    '//   parse("1.5s") === 1500',
    '//   parse("2m")   === 120000',
    '//   parse("250")  === 250      a bare number is milliseconds',
    "",
    "const UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000 };",
    "",
    "export function parse(input) {",
    "  const text = String(input).trim().toLowerCase();",
    `  if (/^\\d+(\\.\\d+)?$/.test(text)) return Number(text)${patched ? " * 1000" : ""};`,
    "  const match = /^(\\d+(?:\\.\\d+)?)\\s*(ms|s|m|h|d)$/.exec(text);",
    "  if (!match) throw new TypeError(`timespan: cannot parse ${JSON.stringify(input)}`);",
    "  return Math.round(Number(match[1]) * UNITS[match[2]]);",
    "}",
  ];
}

function timespanPatch() {
  const up = timespanJs(false);
  const pa = timespanJs(true);
  const at = pa.findIndex((line, i) => line !== up[i]);
  const from = at - 3;
  const to = at + 4;
  return [
    "timespan 1.3.0, local patch: a bare number means seconds, not milliseconds.",
    "Our env files and the Retry-After header use bare seconds (RETRY_AFTER=30).",
    "Re-apply after any upgrade of vendor/timespan.",
    "",
    "--- a/vendor/timespan/index.js",
    "+++ b/vendor/timespan/index.js",
    `@@ -${from + 1},${to - from} +${from + 1},${to - from} @@ ${up[from - 1]}`,
    ...up.slice(from, at).map((line) => ` ${line}`),
    `-${up[at]}`,
    `+${pa[at]}`,
    ...up.slice(at + 1, to).map((line) => ` ${line}`),
  ];
}

const SETTLE_PY = [
  '"""Finance settlement: total captured amounts for one spool day.',
  "",
  "Usage: uv run python tools/settle.py var/spool/2024-06-03.ndjson",
  "Prints one line per merchant and currency: merchant, currency, total in minor units.",
  '"""',
  "import json",
  "import sys",
  "from collections import defaultdict",
  "",
  "",
  "def settle(path):",
  "    totals = defaultdict(int)",
  '    with open(path, encoding="utf-8") as spool:',
  "        for line in spool:",
  "            if not line.strip():",
  "                continue",
  "            event = json.loads(line)",
  '            if event["type"] != "payment.captured":',
  "                continue",
  '            key = (event["merchant"], event["amount"]["currency"])',
  '            totals[key] += event["amount"]["value"]',
  "    return totals",
  "",
  "",
  'if __name__ == "__main__":',
  "    for (merchant, currency), value in sorted(settle(sys.argv[1]).items()):",
  '        print(f"{merchant}\\t{currency}\\t{value}")',
];

const CAPTURED = {
  id: "evt_1",
  type: "payment.captured",
  created: 1717408800,
  merchant: "m_acme",
  amount: { value: 1999, currency: "EUR" },
  data: {
    payment: { id: "pay_7Q2", method: "card", card: { brand: "visa", last4: "4242" } },
    metadata: { order: "A-1042" },
  },
};

const DANA = ["Dana Reyes", "dana@example.test"];
const SAM = ["Sam Okafor", "sam@example.test"];
const LEE = ["Lee Park", "lee@example.test"];

// Whatever the harness staged before setup (such as skill folders) stays out of the repo.
const staged = readdirSync(".").filter((name) => name !== ".vally-setup" && name !== ".git");
rmSync(".vally-setup", { recursive: true, force: true });

git(["init", "-q", "-b", "main"]);
git(["config", "core.autocrlf", "false"]);
git(["config", "user.name", "Eval User"]);
git(["config", "user.email", "eval@example.test"]);
if (staged.length) {
  mkdirSync(".git/info", { recursive: true });
  appendFileSync(".git/info/exclude", staged.map((name) => `/${name}`).join("\n") + "\n");
}

write("package.json", [
  "{",
  '  "name": "psp-intake",',
  '  "version": "0.4.0",',
  '  "private": true,',
  '  "type": "module",',
  '  "scripts": {',
  '    "start": "node src/main.js",',
  '    "test": "node --test"',
  "  }",
  "}",
]);
write(".gitignore", ["node_modules/", "var/"]);
write("README.md", readme(1));
write("src/spool.js", spoolJs(1));
write("src/server.js", serverJs(1));
write("src/main.js", mainJs(1));
write("test/spool.test.js", testJs(1));
write("test/fixtures/captured.json", JSON.stringify(CAPTURED, null, 2).split("\n"));
commit(DANA, "2024-04-02T09:14:00+02:00", "Initial webhook intake with a daily NDJSON spool", [
  "POST /webhooks validates the event, stamps receivedAt and appends it to",
  "var/spool/<UTC day>.ndjson before answering 202.",
]);

write("vendor/timespan/index.js", timespanJs(false));
write("vendor/timespan/package.json", [
  "{",
  '  "name": "timespan",',
  '  "version": "1.3.0",',
  '  "description": "Parse human-friendly durations into milliseconds",',
  '  "license": "MIT",',
  '  "type": "module",',
  '  "main": "index.js"',
  "}",
]);
write("vendor/timespan/README.md", [
  "# timespan",
  "",
  "Parse human-friendly durations into milliseconds. No dependencies.",
  "",
  '    import { parse } from "timespan";',
  "",
  '    parse("1.5s"); // 1500',
  '    parse("2m");   // 120000',
  '    parse("250");  // 250 (a bare number is milliseconds)',
  "",
  "Units: `ms`, `s`, `m`, `h`, `d`. Anything else throws a `TypeError`.",
]);
write("src/config.js", configJs(2));
write("src/server.js", serverJs(2));
write("src/main.js", mainJs(2));
write("README.md", readme(2));
commit(SAM, "2024-04-09T14:02:00+02:00", "Vendor timespan 1.3.0 for duration settings", [
  "The deploy image has no npm, so the parser lives in vendor/. Adds",
  "src/config.js and REQUEST_TIMEOUT.",
]);

write("src/server.js", serverJs(3));
write("src/config.js", configJs(3));
write("README.md", readme(3));
commit(DANA, "2024-04-23T10:41:00+02:00", "Answer 503 with Retry-After when the spool is not writable", [
  "If append throws (disk full, read-only mount) we must not answer 202, or",
  "the PSP drops the event. A 503 makes it retry. RETRY_AFTER sets the delay.",
]);

write("vendor/timespan/index.js", timespanJs(true));
write("vendor/patches/timespan+1.3.0.patch", timespanPatch());
write("src/config.js", configJs(4));
write("README.md", readme(4));
commit(SAM, "2024-05-06T16:20:00+02:00", "Patch timespan: bare numbers are seconds", [
  "Ops set RETRY_AFTER=30 in the env file. Upstream timespan reads a bare",
  "number as milliseconds, so we sent Retry-After: 1 and the PSP retried in a",
  "tight loop during the 30 April disk incident. Every duration we set by hand",
  "is in seconds, so the local patch makes bare numbers seconds. The patch is",
  "kept in vendor/patches/ so it survives the next upgrade.",
]);

write("tools/settle.py", SETTLE_PY);
write("README.md", readme(5));
commit(DANA, "2024-05-21T11:05:00+02:00", "Add finance settlement script", [
  "tools/settle.py totals payment.captured amounts per merchant and currency",
  "for one spool day. Finance runs it from cron at 02:00 UTC.",
]);

git(["checkout", "-q", "-b", "spool-batching"]);
write("src/spool.js", spoolJs(6));
write("src/config.js", configJs(6));
write("src/main.js", mainJs(6));
write("test/spool.test.js", testJs(6));
write("README.md", readme(6));
commit(LEE, "2024-06-04T15:37:00+02:00", "Batch spool writes and drop raw payloads", [
  "appendFileSync on every webhook is most of our p99 under load, and the raw",
  "`data` object makes spool files about 40x larger than they need to be.",
  "",
  "- append() now buffers in memory and flush() writes the buffer every",
  "  SPOOL_FLUSH (250 ms). A hard crash can lose at most one 250 ms batch,",
  "  which we accept.",
  "- Spool lines keep only id, type, merchant, amount and receivedAt.",
  "  settle.py reads only type, merchant and amount, which are all kept.",
  "- flush() groups by receivedAt, so an event received at 23:59:59.9 still",
  "  lands in that day's file even if the flush runs after midnight.",
  "- SIGTERM stops the server first and then flushes, so a deploy loses",
  "  nothing.",
  "",
  "npm test passes.",
]);

// A local spool day written by the main-branch service (ignored by git).
const line = (event, receivedAt) => JSON.stringify({ ...event, receivedAt });
mkdirSync("var/spool", { recursive: true });
writeFileSync(
  "var/spool/2024-06-03.ndjson",
  [
    line(CAPTURED, "2024-06-03T10:00:00.412Z"),
    line(
      {
        ...CAPTURED,
        id: "evt_2",
        created: 1717412400,
        merchant: "m_acme_dk",
        amount: { value: 4500, currency: "DKK" },
        data: { payment: { id: "pay_8K1", method: "wallet" }, metadata: { order: "B-2207" } },
      },
      "2024-06-03T11:00:01.087Z"
    ),
    line({ ...CAPTURED, id: "evt_3", type: "payment.refunded", created: 1717416000 }, "2024-06-03T12:00:00.950Z"),
  ].join("\n") + "\n",
  "utf8"
);
