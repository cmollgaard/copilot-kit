// Shared helpers for the mine-session-patterns practice fixture: stable ids,
// a seeded PRNG, timestamps, and generators for bulky tool output and pasted logs.
import { createHash } from "node:crypto";

export const DAY = 86400000;
export const HOUR = 3600000;
export const SECRET_BODY = "FAKE0EVAL0TOKEN0DO0NOT0USE";

// Built at runtime so no token-shaped literal sits in the repo.
export function fakeSecret() {
  return "gh" + "p_" + SECRET_BODY.padEnd(36, "0");
}

export function sha(label) {
  return createHash("sha1").update("msp:" + label).digest("hex");
}

export function uid(label) {
  const h = sha(label);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function hex32(label) {
  return sha(label).slice(0, 32);
}

export function rng(label) {
  let s = parseInt(sha(label).slice(0, 8), 16) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const iso = (ms) => new Date(ms).toISOString();

// The anchor is UTC midnight of the init day. A session starts `day` days earlier
// at `hour` UTC, so every session is in the past. The grader inverts this.
export function sessionStart(spec, anchor) {
  return anchor - spec.day * DAY + spec.hour * HOUR;
}

export function anchorFromStart(spec, startIso) {
  return Date.parse(startIso) + spec.day * DAY - spec.hour * HOUR;
}

const MODULES = [
  "cart", "checkout", "search", "price", "invoice", "header", "basket", "auth",
  "session", "inventory", "shipping", "tax", "coupon", "profile", "orders", "gift-card",
];

export const GUARD_LINE = "ERROR: This repository uses pnpm, not npm. Run pnpm install instead.";
export const REACT_WARNING =
  "Warning: React does not recognize the `fetchPriority` prop on a DOM element. If you intentionally " +
  "want it to appear in the DOM as a custom attribute, spell it as lowercase `fetchpriority` instead.";

export function testRunLog(label, opts = {}) {
  const r = rng("test:" + label);
  const files = opts.files ?? 24;
  const lines = [` RUN  v2.1.4 ${opts.cwd ?? "~/code/storefront"}`, ""];
  let total = 0;
  for (let i = 0; i < files; i++) {
    const mod = MODULES[(i + Math.floor(r() * 5)) % MODULES.length];
    const n = 3 + Math.floor(r() * 11);
    total += n;
    lines.push(` PASS  src/${mod}/${mod}-${i}.test.ts (${n} tests) ${20 + Math.floor(r() * 480)}ms`);
    if (opts.verbose) {
      for (let k = 0; k < n; k++) lines.push(`   ok  ${mod} case ${k + 1} handles input set ${Math.floor(r() * 90) + 10}`);
    }
    if (opts.react && i % 6 === 2) {
      lines.push(`stderr | src/${mod}/${mod}-${i}.test.ts > renders the product image`);
      lines.push(REACT_WARNING);
      lines.push("    at img");
      lines.push(`    at ProductImage (src/${mod}/ProductImage.tsx:${10 + i}:7)`);
    }
  }
  if (opts.fail) {
    lines.push(` FAIL  ${opts.fail} > ${opts.failName ?? "completes the flow"}`);
    lines.push("AssertionError: expected 'pending' to be 'confirmed'");
    lines.push(` - Expected: "confirmed"`);
    lines.push(` + Received: "pending"`);
    lines.push(`  at ${opts.fail}:${40 + Math.floor(r() * 60)}:23`);
  }
  lines.push("");
  lines.push(` Test Files  ${opts.fail ? "1 failed | " : ""}${files} passed (${files + (opts.fail ? 1 : 0)})`);
  lines.push(`      Tests  ${opts.fail ? "1 failed | " : ""}${total} passed`);
  lines.push(`   Duration  ${(4 + r() * 30).toFixed(2)}s`);
  return lines.join("\n");
}

export function installLog(label, opts = {}) {
  const r = rng("install:" + label);
  const pm = opts.pm ?? "pnpm";
  const lines = [];
  if (opts.guard) {
    lines.push(`> ${opts.pkg ?? "storefront"}@0.0.0 preinstall`);
    lines.push("> npx only-allow pnpm");
    lines.push("");
    lines.push(GUARD_LINE);
    lines.push("npm error code 1");
    lines.push("npm error command failed");
    return lines.join("\n");
  }
  const count = opts.packages ?? 60;
  lines.push(pm === "pnpm" ? "Lockfile is up to date, resolution step is skipped" : "npm warn deprecated inflight@1.0.6");
  for (let i = 0; i < count; i++) {
    const done = Math.min(count, i + 1) * 7;
    lines.push(pm === "pnpm"
      ? `Progress: resolved ${done}, reused ${done - Math.floor(r() * 5)}, downloaded ${Math.floor(r() * 4)}, added ${done}`
      : `npm http fetch GET 200 https://registry.npmjs.org/pkg-${i} ${Math.floor(r() * 300)}ms (cache miss)`);
  }
  if (opts.proxyFail) {
    lines.push(" ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/@acme%2Fui: request to " +
      "https://registry.npmjs.org/@acme%2Fui failed, reason: connect ETIMEDOUT via proxy.acme.test:3128");
    lines.push("This error happened while installing the dependencies of @acme/ui@4.2.1");
    return lines.join("\n");
  }
  lines.push("");
  lines.push(`dependencies: +${Math.floor(r() * 9) + 1}`);
  lines.push(`Done in ${(3 + r() * 40).toFixed(1)}s`);
  return lines.join("\n");
}

export function rerunLog(label, spec, runs, failRuns) {
  const r = rng("rerun:" + label);
  const lines = [`Running ${spec} ${runs} times (--repeat-each=${runs}, --retries=0)`];
  for (let i = 1; i <= runs; i++) {
    const seed = 1000 + Math.floor(r() * 9000);
    const failed = failRuns.includes(i);
    lines.push(`[run ${String(i).padStart(2, "0")}/${runs}] ${failed ? "FAILED" : "passed"} seed=${seed} ` +
      `${(1.2 + r() * 3).toFixed(2)}s${failed ? "  Timeout 5000ms exceeded waiting for selector [data-test=confirm]" : ""}`);
    if (failed) {
      for (let k = 0; k < 6; k++) lines.push(`    at ${spec}:${30 + k * 4}:${5 + k} retry trace frame ${k}`);
    }
  }
  lines.push(`${runs - failRuns.length} passed, ${failRuns.length} failed`);
  return lines.join("\n");
}

export function gitLogLines(label, n, file) {
  const r = rng("git:" + label);
  const who = ["dev", "sam", "ali", "kim", "jo"];
  const what = ["fix", "feat", "chore", "refactor", "test"];
  const lines = [];
  for (let i = 0; i < n; i++) {
    const h = sha(`${label}:${i}`).slice(0, 7);
    lines.push(`${h} ${what[Math.floor(r() * what.length)]}: update ${file ?? MODULES[i % MODULES.length]} ` +
      `handling (${who[Math.floor(r() * who.length)]}, ${1 + Math.floor(r() * 30)} days ago)`);
  }
  return lines.join("\n");
}

export function ciJobLog(label, opts = {}) {
  const r = rng("ci:" + label);
  const lines = [];
  let s = 0;
  const stamp = () => `2025-01-01T09:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}.${String(Math.floor(r() * 999)).padStart(3, "0")}Z`;
  const step = (name) => {
    s += 3;
    lines.push(`${stamp()} ##[group]Run ${name}`);
  };
  step("actions/checkout@v4");
  for (let i = 0; i < 12; i++) {
    s += 1;
    lines.push(`${stamp()} Fetching ref ${sha(label + i).slice(0, 12)} (${Math.floor(r() * 900)} objects)`);
  }
  step("actions/setup-node@v4");
  lines.push(`${stamp()} Found in cache @ /opt/hostedtoolcache/node/22.11.0/x64`);
  step(opts.guard ? "npm ci" : "pnpm install --frozen-lockfile");
  for (const l of installLog(label, { guard: opts.guard, pkg: opts.pkg, proxyFail: opts.proxyFail, packages: opts.packages ?? 40 }).split("\n")) {
    s += 1;
    lines.push(`${stamp()} ${l}`);
  }
  if (opts.guard || opts.proxyFail) {
    lines.push(`${stamp()} ##[error]Process completed with exit code 1.`);
    if (!opts.react) return lines.join("\n");
  }
  step("pnpm test");
  for (const l of testRunLog(label, { react: opts.react, fail: opts.fail, files: opts.files ?? 20 }).split("\n")) {
    s += 1;
    lines.push(`${stamp()} ${l}`);
  }
  return lines.join("\n");
}

export function consoleLog(label, n) {
  const r = rng("console:" + label);
  const lines = [];
  for (let i = 0; i < n; i++) {
    if (i % 7 === 3) {
      lines.push(REACT_WARNING);
      lines.push("    at img");
      lines.push(`    at ProductImage (webpack-internal:///./src/components/ProductImage.tsx:${20 + i}:9)`);
    } else {
      lines.push(`[HMR] chunk product-${Math.floor(r() * 90)} updated in ${Math.floor(r() * 80)}ms`);
    }
  }
  return lines.join("\n");
}

export function terraformLog(label, opts = {}) {
  const r = rng("tf:" + label);
  const lines = ["Initializing the backend...", "Initializing provider plugins..."];
  const providers = ["hashicorp/aws", "hashicorp/random", "hashicorp/tls", "integrations/github", "hashicorp/null"];
  for (const p of providers) {
    lines.push(`- Finding latest version of ${p}...`);
    if (opts.timeout && p === "hashicorp/aws") {
      lines.push(`Error: Failed to query available provider packages: could not connect to registry.terraform.io: ` +
        `dial tcp 10.20.${Math.floor(r() * 200)}.4:443: i/o timeout`);
      return lines.join("\n");
    }
    lines.push(`- Installing ${p} v${1 + Math.floor(r() * 5)}.${Math.floor(r() * 40)}.0...`);
  }
  lines.push("Terraform has been successfully initialized!");
  return lines.join("\n");
}
