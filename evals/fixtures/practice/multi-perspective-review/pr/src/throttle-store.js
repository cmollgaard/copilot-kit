import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { dirname } from "node:path";

// Keys stay in the order they were last set, so the first key is the one set longest ago.
export function createMemoryStore(entries = []) {
  const map = new Map(entries);
  return {
    get: (key) => map.get(key),
    has: (key) => map.has(key),
    set(key, value) {
      map.delete(key);
      map.set(key, value);
    },
    delete: (key) => map.delete(key),
    size: () => map.size,
    oldestKey: () => map.keys().next().value,
    entries: () => [...map.entries()],
  };
}

// R4 in docs/design/login-throttling.md: no failure may be lost, so every change is
// written out and flushed to disk before the caller continues.
export function createFileStore(file) {
  const memory = createMemoryStore(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
  mkdirSync(dirname(file), { recursive: true });

  function persist() {
    const tmp = `${file}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify(memory.entries()));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  }

  return {
    ...memory,
    set(key, value) {
      memory.set(key, value);
      persist();
    },
    delete(key) {
      const removed = memory.delete(key);
      persist();
      return removed;
    },
  };
}
