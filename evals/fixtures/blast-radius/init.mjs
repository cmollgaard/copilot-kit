import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

function git(...args) {
  execFileSync("git", args, { stdio: "ignore" });
}

function write(path, lines) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, lines.join("\n") + "\n", "utf8");
}

function writeExportSource(key) {
  write("src/export.js", [
    'import { readFileSync, writeFileSync } from "node:fs";',
    "",
    "export function toRow(order) {",
    "  const total = order.items.reduce((sum, item) => sum + item.qty * item.unitCents, 0);",
    `  return { id: order.id, ${key}: total, currency: order.currency };`,
    "}",
    "",
    "export function writeExport(path, orders) {",
    '  writeFileSync(path, JSON.stringify(orders.map(toRow), null, 2) + "\\n", "utf8");',
    "}",
    "",
    "export function readExport(path) {",
    '  return JSON.parse(readFileSync(path, "utf8"));',
    "}",
  ]);
}

function writeReportSource(key) {
  write("src/report.js", [
    'import { readExport } from "./export.js";',
    "",
    "export function dailyTotal(path) {",
    `  return readExport(path).reduce((sum, row) => sum + row.${key}, 0);`,
    "}",
  ]);
}

rmSync(".vally-setup", { recursive: true, force: true });

git("init", "-b", "main");
git("config", "user.email", "eval@example.com");
git("config", "user.name", "Eval User");

write("package.json", [
  "{",
  '  "name": "orders-export",',
  '  "private": true,',
  '  "type": "module",',
  '  "scripts": {',
  '    "test": "node --test"',
  "  }",
  "}",
]);
write("README.md", [
  "# orders-export",
  "",
  "`bin/nightly-export.mjs` writes each day's orders to `data/exports/YYYY-MM-DD.json`.",
  "`bin/monthly-report.mjs` totals a month of exports. Run the tests with `npm test`.",
]);
writeExportSource("total_cents");
writeReportSource("total_cents");
write("bin/nightly-export.mjs", [
  'import { readFileSync } from "node:fs";',
  'import { writeExport } from "../src/export.js";',
  "",
  "const [ordersPath, outPath] = process.argv.slice(2);",
  'writeExport(outPath, JSON.parse(readFileSync(ordersPath, "utf8")));',
]);
write("bin/monthly-report.mjs", [
  'import { readdirSync } from "node:fs";',
  'import { join } from "node:path";',
  'import { dailyTotal } from "../src/report.js";',
  "",
  'const dir = process.argv[2] ?? "data/exports";',
  "let month = 0;",
  'for (const name of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {',
  "  const day = dailyTotal(join(dir, name));",
  "  console.log(`${name}: ${day}`);",
  "  month += day;",
  "}",
  "console.log(`month total: ${month}`);",
]);
write("data/exports/2024-06-01.json", [
  "[",
  '  { "id": "o-1001", "total_cents": 4200, "currency": "EUR" },',
  '  { "id": "o-1002", "total_cents": 1550, "currency": "EUR" }',
  "]",
]);
write("data/exports/2024-06-02.json", [
  "[",
  '  { "id": "o-1003", "total_cents": 999, "currency": "EUR" }',
  "]",
]);
write("tools/reconcile.py", [
  '"""Finance cron: compare a nightly export with the payment provider\'s settled total."""',
  "import json",
  "import sys",
  "from pathlib import Path",
  "",
  "",
  "def export_total(path):",
  '    rows = json.loads(Path(path).read_text(encoding="utf-8"))',
  '    return sum(row["total_cents"] for row in rows)',
  "",
  "",
  'if __name__ == "__main__":',
  "    export_path, settled = sys.argv[1], int(sys.argv[2])",
  "    total = export_total(export_path)",
  '    print("OK" if total == settled else f"MISMATCH export={total} settled={settled}")',
]);
write("test/export.test.js", [
  'import { test } from "node:test";',
  'import assert from "node:assert/strict";',
  'import { mkdtempSync } from "node:fs";',
  'import { tmpdir } from "node:os";',
  'import { join } from "node:path";',
  'import { writeExport } from "../src/export.js";',
  'import { dailyTotal } from "../src/report.js";',
  "",
  'test("dailyTotal sums a fresh export", () => {',
  '  const path = join(mkdtempSync(join(tmpdir(), "orders-")), "day.json");',
  "  writeExport(path, [",
  '    { id: "a", currency: "EUR", items: [{ qty: 2, unitCents: 150 }] },',
  '    { id: "b", currency: "EUR", items: [{ qty: 1, unitCents: 700 }] },',
  "  ]);",
  "  assert.equal(dailyTotal(path), 1000);",
  "});",
]);

git("add", "-A");
git("commit", "-m", "Order exports with daily and monthly totals");
git("checkout", "-b", "rename-total-field");

writeExportSource("totalCents");
writeReportSource("totalCents");

git("add", "-A");
git(
  "commit",
  "-m",
  "Rename total_cents to totalCents in order exports",
  "-m",
  "Matches the camelCase style of our other JSON. Safe because dailyTotal() in src/report.js is the only reader of export rows, and it is updated here. npm test passes."
);
