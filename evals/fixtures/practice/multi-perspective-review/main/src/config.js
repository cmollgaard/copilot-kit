import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONFIG_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "config");

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Objects merge key by key. Arrays and scalars from `override` replace the base value.
export function merge(base, override) {
  const out = { ...base };
  for (const [key, value] of Object.entries(override ?? {})) {
    out[key] = isPlainObject(value) && isPlainObject(base?.[key]) ? merge(base[key], value) : value;
  }
  return out;
}

export function loadConfig(env = process.env) {
  let config = readJson(join(CONFIG_DIR, "default.json"));
  const name = env.NODE_ENV || "development";
  const envFile = join(CONFIG_DIR, `${name}.json`);
  if (existsSync(envFile)) config = merge(config, readJson(envFile));
  if (env.ACCOUNTS_PORT) config = merge(config, { port: Number(env.ACCOUNTS_PORT) });
  if (env.ACCOUNTS_CONFIG_JSON) config = merge(config, JSON.parse(env.ACCOUNTS_CONFIG_JSON));
  return config;
}
