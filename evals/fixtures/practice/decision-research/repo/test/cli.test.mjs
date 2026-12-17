import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";

const CLI = path.join(import.meta.dirname, "..", "bin", "deploy-notes.mjs");
const SAMPLE = path.join(import.meta.dirname, "..", "CHANGES.md");

function run(args) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

test("renders the sample changes", () => {
  const out = run(["--no-color", SAMPLE]);
  assert.match(out, /3 changes in this deploy/);
  assert.match(out, /- OPS-101 Retry the upload step/);
});

test("uses the beta template", () => {
  const out = run(["--no-color", "--channel", "beta", SAMPLE]);
  assert.match(out, /Beta channel: 3 changes/);
});

test("rejects unknown long options", () => {
  assert.throws(() => run(["--bogus", SAMPLE]), /unknown option --bogus/);
});
