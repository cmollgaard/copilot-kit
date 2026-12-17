#!/usr/bin/env node
// deploy-notes: render release notes for a deploy from a CHANGES.md file.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { loadEntries, renderNotes } from "../lib/notes.mjs";

const TEMPLATE_DIR = path.join(import.meta.dirname, "..", "templates");

const USAGE = `Usage: deploy-notes [options] [CHANGES_FILE]

Options:
  --out FILE        write the notes to FILE instead of stdout
  --channel NAME    template to use: stable (default) or beta
  --verbose         print a short summary to stderr
  --no-color        plain output, no bold
  --help            show this help
`;

function fail(message) {
  process.stderr.write(`deploy-notes: ${message}\n`);
  process.exit(2);
}

// Ad-hoc argument loop. It grew one flag at a time.
const opts = { out: null, channel: "stable", verbose: false, color: true, file: "CHANGES.md" };
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if (arg === "--help") {
    process.stdout.write(USAGE);
    process.exit(0);
  } else if (arg === "--out") {
    opts.out = argv[++i];
  } else if (arg === "--channel") {
    opts.channel = argv[++i];
  } else if (arg === "--verbose") {
    opts.verbose = true;
  } else if (arg === "--no-color") {
    opts.color = false;
  } else if (arg.startsWith("--")) {
    fail(`unknown option ${arg}`);
  } else {
    opts.file = arg;
  }
}

if (!["stable", "beta"].includes(opts.channel)) {
  fail(`unknown channel ${opts.channel}`);
}

let text;
try {
  text = readFileSync(opts.file, "utf8");
} catch {
  fail(`cannot read ${opts.file}`);
}

const entries = loadEntries(text);
const template = readFileSync(path.join(TEMPLATE_DIR, `${opts.channel}.md`), "utf8");
const notes = renderNotes(template, entries, { color: opts.color && !opts.out });

if (opts.out) {
  writeFileSync(opts.out, notes);
} else {
  process.stdout.write(notes);
}

if (opts.verbose) {
  const last = entries.at(-1)?.id ?? "none";
  process.stderr.write(`${entries.length} changes, last ${last}\n`);
}
