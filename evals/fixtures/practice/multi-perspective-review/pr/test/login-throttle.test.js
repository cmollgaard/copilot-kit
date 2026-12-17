import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DEFAULTS, createLoginThrottle, resolveOptions } from "../src/login-throttle.js";
import { createFileStore, createMemoryStore } from "../src/throttle-store.js";

function clock(start = 1_700_000_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (seconds) => {
    t += seconds * 1000;
  };
  return now;
}

test("the default window is 15 minutes", () => {
  assert.equal(DEFAULTS.windowSeconds, 900);
});

test("options must be positive integers", () => {
  assert.throws(() => resolveOptions({ maxFailures: 0 }), /maxFailures/);
  assert.throws(() => resolveOptions({ windowSeconds: "900" }), /windowSeconds/);
});

test("blocks once a key has maxFailures failures in the window", () => {
  const now = clock();
  const throttle = createLoginThrottle({ now, store: createMemoryStore(), maxFailures: 3, windowSeconds: 60 });
  for (let i = 0; i < 3; i++) {
    assert.equal(throttle.check("198.51.100.7").allowed, true);
    throttle.recordFailure("198.51.100.7");
    now.advance(1);
  }
  assert.deepEqual(throttle.check("198.51.100.7"), { allowed: false, retryAfterSeconds: 57 });
  assert.equal(throttle.check("198.51.100.8").allowed, true);
});

test("failures age out of the window", () => {
  const now = clock();
  const throttle = createLoginThrottle({ now, store: createMemoryStore(), maxFailures: 2, windowSeconds: 60 });
  throttle.recordFailure("198.51.100.7");
  throttle.recordFailure("198.51.100.7");
  assert.equal(throttle.check("198.51.100.7").allowed, false);
  now.advance(61);
  assert.deepEqual(throttle.check("198.51.100.7"), { allowed: true, remaining: 2 });
});

test("when the table is full the key whose last failure is oldest is dropped", () => {
  const now = clock();
  const store = createMemoryStore();
  const throttle = createLoginThrottle({ now, store, maxFailures: 1, windowSeconds: 60, maxTrackedClients: 2 });
  throttle.recordFailure("198.51.100.1");
  throttle.recordFailure("198.51.100.2");
  throttle.recordFailure("198.51.100.1");
  throttle.recordFailure("198.51.100.3");
  assert.equal(store.has("198.51.100.2"), false);
  assert.equal(store.has("198.51.100.1"), true);
  assert.equal(store.has("198.51.100.3"), true);
});

test("the file store keeps counts across a restart", () => {
  const varDir = fileURLToPath(new URL("../var/", import.meta.url));
  mkdirSync(varDir, { recursive: true });
  const dir = mkdtempSync(varDir + "test-");
  try {
    const file = `${dir}/state.json`;
    const now = clock();
    const first = createLoginThrottle({ now, store: createFileStore(file), maxFailures: 2, windowSeconds: 60 });
    first.recordFailure("198.51.100.7");
    first.recordFailure("198.51.100.7");
    const second = createLoginThrottle({ now, store: createFileStore(file), maxFailures: 2, windowSeconds: 60 });
    assert.equal(second.check("198.51.100.7").allowed, false);
    assert.match(readFileSync(file, "utf8"), /198\.51\.100\.7/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.todo("per-account ceiling (waiting on the ACC-212 decision)");
