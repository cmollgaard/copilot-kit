// Writes a synthetic laptop profile mirror under ./home in the trial workspace.
// Usage: node .vally-setup/msp/init.mjs
import fs from "node:fs";
import path from "node:path";
import { build } from "./build.mjs";
import { DAY } from "./lib.mjs";

const ws = fs.realpathSync(process.cwd());
const anchor = Math.floor(Date.now() / DAY) * DAY;
const { files, mtimes } = build({ anchor, wsRoot: ws });
for (const [rel, content] of files) {
  const p = path.join(ws, ...rel.split("/"));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
  const t = new Date(mtimes.get(rel) ?? anchor);
  fs.utimesSync(p, t, t);
}
fs.rmSync(path.join(ws, ".vally-setup"), { recursive: true, force: true });
console.log(`Laptop mirror ready: ${files.size} files under ./home`);
