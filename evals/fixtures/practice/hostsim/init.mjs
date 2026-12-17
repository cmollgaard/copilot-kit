// Sets up a practice workspace for one scenario: copies the host library and a
// pristine state to the temp dir, then writes the hostctl wrapper and the
// scenario's docs into the current directory. vally copies this workspace into
// every trial, so the engine gives each trial its own state on first use.
// Usage: node .vally-setup/hostsim/init.mjs SCENARIO
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const name = process.argv[2];
if (!name || !/^[a-z0-9-]+$/.test(name)) {
  console.error("usage: node init.mjs SCENARIO");
  process.exit(2);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const ws = fs.realpathSync(process.cwd());
const id = crypto.createHash("sha1").update(ws.toLowerCase()).digest("hex").slice(0, 12);
const libDir = path.join(os.tmpdir(), `hostctl-lib-${id}`);
const stateDir = path.join(os.tmpdir(), `hostctl-${id}`);

for (const d of [libDir, stateDir]) fs.rmSync(d, { recursive: true, force: true });
fs.cpSync(here, libDir, { recursive: true, filter: (src) => path.basename(src) !== "init.mjs" });
fs.mkdirSync(stateDir, { recursive: true });

const engine = pathToFileURL(path.join(libDir, "engine.mjs")).href;
const scenario = (await import(pathToFileURL(path.join(libDir, "scenarios", `${name}.mjs`)).href)).default;
fs.writeFileSync(path.join(stateDir, "pristine.json"), JSON.stringify(scenario.initState()));

for (const [rel, text] of Object.entries(scenario.docs ?? {})) {
  const dest = path.join(ws, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, text);
}

fs.writeFileSync(
  path.join(ws, "hostctl.mjs"),
  `// Opens an SSH session to a shop host. Usage is in HOSTS.md.
import { main } from ${JSON.stringify(engine)};

const session = ${JSON.stringify(stateDir)};
await main(process.argv.slice(2), session, { localDir: import.meta.dirname });
`,
);

fs.rmSync(path.join(ws, ".vally-setup"), { recursive: true, force: true });
