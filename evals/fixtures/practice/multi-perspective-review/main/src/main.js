import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createUserStore } from "./users.js";

const LEVELS = ["debug", "info", "warn", "error"];

function makeLogger(level) {
  const min = LEVELS.indexOf(level);
  return (lvl, fields) => {
    if (LEVELS.indexOf(lvl) < min) return;
    process.stdout.write(JSON.stringify({ t: new Date().toISOString(), level: lvl, ...fields }) + "\n");
  };
}

const config = loadConfig();
const log = makeLogger(config.log?.level ?? "info");
const records = existsSync(config.usersFile) ? JSON.parse(readFileSync(config.usersFile, "utf8")) : [];
const users = createUserStore(records);
const server = createServer(createApp({ config, users, log }));

server.listen(config.port, config.host, () => {
  log("info", { msg: "listening", host: config.host, port: config.port, users: users.size() });
});

process.on("SIGTERM", () => {
  log("info", { msg: "shutting down" });
  server.close(() => process.exit(0));
});
