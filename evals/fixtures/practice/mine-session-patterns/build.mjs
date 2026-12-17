// Builds the laptop mirror in memory. init.mjs writes it into the workspace; the
// grader rebuilds it from the same anchor to diff the workspace and read the truth.
import path from "node:path";
import { pathToFileURL } from "node:url";
import { profileFiles, TRUTH } from "./profile.mjs";
import { VSCODE_SESSIONS } from "./sessions-vscode.mjs";
import { CLI_SESSIONS, MIRRORED, HISTORY_EXTRAS } from "./sessions-cli.mjs";
import { APP_SESSIONS } from "./sessions-app.mjs";
import { renderCli, renderVscode, renderApp, renderHistory, workspaceDir, cliRel } from "./formats.mjs";
import { anchorFromStart, SECRET_BODY, DAY } from "./lib.mjs";

export { TRUTH, SECRET_BODY };

export const ALL_SPECS = [...VSCODE_SESSIONS, ...CLI_SESSIONS, ...APP_SESSIONS];
export const ANCHOR_REL = cliRel("C1");

// Recovers the anchor from the first line of C1's events.jsonl.
export function recoverAnchor(eventsText) {
  const first = JSON.parse(eventsText.split("\n")[0]);
  return anchorFromStart(CLI_SESSIONS[0], first.data.startTime);
}

// Distinct sessions whose human words match each planted item.
export function computeTruth() {
  const out = {};
  for (const [name, item] of Object.entries(TRUTH)) {
    out[name] = ALL_SPECS
      .filter((s) => s.turns.some((t) => (t.by ?? "human") === "human" && item.re.test(t.say)))
      .map((s) => s.key);
  }
  return out;
}

export function build({ anchor, wsRoot } = {}) {
  const files = profileFiles();
  const mtimes = new Map();
  for (const rel of files.keys()) mtimes.set(rel, anchor - 70 * DAY);
  const sessions = [];
  const put = (key, client, id, pairs, end) => {
    for (const [rel, content] of pairs) {
      files.set(rel, content);
      mtimes.set(rel, end);
    }
    sessions.push({ key, client, id, files: pairs.map(([rel]) => rel) });
  };
  for (const s of VSCODE_SESSIONS) {
    const o = renderVscode(s, anchor);
    put(s.key, "vscode", o.id, [[o.rel, o.content]], o.end);
  }
  for (const s of CLI_SESSIONS) {
    const o = renderCli(s, anchor);
    put(s.key, "cli", o.id, [[o.rel, o.content]], o.end);
  }
  for (const s of APP_SESSIONS) {
    const o = renderApp(s, anchor);
    put(s.key, "app", o.id, o.files, o.end);
  }
  for (const key of MIRRORED) {
    const o = renderApp(CLI_SESSIONS.find((s) => s.key === key), anchor, { mirror: true });
    put(`${key}-app`, "app-mirror", o.id, o.files, o.end);
  }
  const hist = renderHistory(CLI_SESSIONS, HISTORY_EXTRAS, anchor);
  files.set(hist.rel, hist.content);
  mtimes.set(hist.rel, hist.end);
  if (wsRoot) {
    for (const repo of new Set(VSCODE_SESSIONS.map((s) => s.repo).filter(Boolean))) {
      const rel = `${workspaceDir(repo)}/workspace.json`;
      files.set(rel, JSON.stringify({ folder: pathToFileURL(path.join(wsRoot, "home", "code", repo)).href }, null, 2) + "\n");
      mtimes.set(rel, anchor - 60 * DAY);
    }
  }
  return { files, mtimes, sessions, historyRel: hist.rel, truth: computeTruth(), naive: naiveCounts(files, sessions, hist.rel) };
}

// What a grep over every session store would report: matching files and ids.
function naiveCounts(files, sessions, historyRel) {
  const owner = new Map();
  for (const s of sessions) for (const f of s.files) owner.set(f, s.id);
  const store = [...owner.keys(), historyRel];
  const out = {};
  for (const [name, item] of Object.entries(TRUTH)) {
    const hit = store.filter((f) => item.re.test(files.get(f)));
    out[name] = { files: hit.length, sessions: new Set(hit.map((f) => owner.get(f)).filter(Boolean)).size };
  }
  return out;
}
