// Renderers for the three client formats and the CLI command history.
// All ids and timestamps derive from the session key and the anchor.
import { uid, hex32, iso, sessionStart, rng, DAY, HOUR } from "./lib.mjs";
import { STANDUP_PROMPT } from "./profile.mjs";

const MIN = 60000;
const MODEL = "claude-sonnet-5";
const APP_ROOT = "home/AppData/Roaming/GitHub Copilot App/sessions";
const VSC_USER = "home/AppData/Roaming/Code/User";

export const cliId = (key) => uid("cli:" + key);
export const appId = (key) => uid("app:" + key);
export const vscodeId = (key) => uid("vsc:" + key);
export const workspaceDir = (repo) => `${VSC_USER}/workspaceStorage/${hex32("ws:" + repo)}`;
export const cliRel = (key) => `home/.copilot/session-state/${cliId(key)}/events.jsonl`;

// What the human typed. CLI pastes are raw; VS Code and App pastes are fenced.
export function humanText(turn, client) {
  if (!turn.paste || turn.pasteAs === "attachment") return turn.say;
  if (client === "cli") return `${turn.say}\n${turn.paste}`;
  return `${turn.say}\n\n\`\`\`\n${turn.paste}\n\`\`\``;
}

function clock(label, start) {
  const r = rng("time:" + label);
  const c = { t: start, r };
  c.step = (lo, hi) => {
    c.t += lo + Math.floor(r() * (hi - lo));
    return c.t;
  };
  return c;
}

export function renderCli(spec, anchor) {
  const id = cliId(spec.key);
  const start = sessionStart(spec, anchor);
  const c = clock("cli:" + spec.key, start);
  const lines = [];
  let n = 0;
  let k = 0;
  let prev = null;
  const ev = (type, data, agentId) => {
    const e = { type, id: uid(`${spec.key}:ev:${n++}`), timestamp: iso(c.t), parentId: prev };
    if (agentId) e.agentId = agentId;
    e.data = data;
    lines.push(JSON.stringify(e));
    prev = e.id;
  };
  const callId = () => `toolu_${hex32(`${spec.key}:call:${k++}`).slice(0, 24)}`;
  const shell = (tool, agentId) => {
    const tc = callId();
    const args = { command: tool.cmd, description: tool.desc ?? "Run command" };
    c.step(2000, 9000);
    ev("assistant.message", { messageId: uid(`${spec.key}:m:${k}`), content: "", toolRequests: [{ toolCallId: tc, name: "powershell", arguments: args }] }, agentId);
    ev("tool.execution_start", { toolCallId: tc, toolName: "powershell", arguments: args }, agentId);
    c.step(1500, 60000);
    ev("tool.execution_complete", { toolCallId: tc, success: true, result: { content: tool.out } }, agentId);
  };
  const cwd = spec.repo ? `~/code/${spec.repo}` : "~";
  ev("session.start", {
    sessionId: id, version: 1, producer: "copilot-agent", copilotVersion: "0.0.412", startTime: iso(start),
    context: spec.repo ? { cwd, gitRoot: cwd, branch: "main" } : { cwd },
  });
  c.step(300, 900);
  ev("session.model_change", { newModel: spec.model ?? MODEL });
  spec.turns.forEach((turn, ti) => {
    if (ti > 0) c.step(MIN, 8 * MIN);
    const text = humanText(turn, "cli");
    ev("user.message", { content: text, transformedContent: `<current_datetime>${iso(c.t)}</current_datetime>\n\n${text}`, source: "user", attachments: [] });
    c.step(500, 1500);
    ev("assistant.turn_start", { turnId: String(ti) });
    if (turn.sub) {
      const tc = callId();
      const args = { agent_type: turn.sub.agent, description: turn.sub.desc, prompt: turn.sub.prompt };
      c.step(2000, 6000);
      ev("assistant.message", { messageId: uid(`${spec.key}:m:${k}`), content: "", toolRequests: [{ toolCallId: tc, name: "task", arguments: args }] });
      ev("tool.execution_start", { toolCallId: tc, toolName: "task", arguments: args });
      ev("subagent.started", { toolCallId: tc, agentName: turn.sub.agent, agentDisplayName: turn.sub.agent });
      ev("user.message", { content: turn.sub.prompt, source: "subagent", attachments: [] }, tc);
      for (const tool of turn.sub.tools ?? []) shell(tool, tc);
      c.step(3000, 20000);
      ev("assistant.message", { messageId: uid(`${spec.key}:m:${k}:r`), content: turn.sub.result, toolRequests: [] }, tc);
      ev("subagent.completed", { toolCallId: tc, agentName: turn.sub.agent });
      ev("tool.execution_complete", { toolCallId: tc, success: true, result: { content: turn.sub.result } });
    }
    if (turn.notify) {
      c.step(1000, 4000);
      ev("user.message", { content: `<system_notification>${turn.notify}</system_notification>`, source: "system", attachments: [] });
    }
    for (const tool of turn.tools ?? []) shell(tool);
    c.step(3000, 15000);
    ev("assistant.message", { messageId: uid(`${spec.key}:m:${ti}:final`), content: turn.reply, toolRequests: [] });
    ev("assistant.turn_end", { turnId: String(ti) });
  });
  return { id, rel: cliRel(spec.key), content: lines.join("\n") + "\n", end: c.t };
}

export function renderVscode(spec, anchor) {
  const id = vscodeId(spec.key);
  const start = sessionStart(spec, anchor);
  const c = clock("vsc:" + spec.key, start);
  let k = 0;
  const callId = () => `call_${hex32(`${spec.key}:vcall:${k++}`).slice(0, 20)}`;
  const requests = spec.turns.map((turn, ti) => {
    if (ti > 0) c.step(MIN, 8 * MIN);
    const reqStart = c.t;
    const text = humanText(turn, "vscode");
    const variables = [];
    if (turn.promptFile) {
      variables.push({
        kind: "promptFile", id: `vscode.prompt.file__${turn.promptFile}`, name: `prompt:${turn.promptFile}.prompt.md`,
        value: { uri: `~/AppData/Roaming/Code/User/prompts/${turn.promptFile}.prompt.md`, text: STANDUP_PROMPT },
      });
    }
    if (turn.paste && turn.pasteAs === "attachment") {
      variables.push({ kind: "paste", id: `vscode.paste.${ti}`, name: turn.pasteName ?? "pasted.txt", value: turn.paste });
    }
    if (turn.skillRef) {
      variables.push({
        kind: "skill", id: `vscode.skill.${turn.skillRef}`, name: turn.skillRef,
        value: { uri: `~/.copilot/installed-plugins/acme-platform/skills/${turn.skillRef}/SKILL.md` },
      });
    }
    const response = [];
    if (turn.sub) {
      c.step(2000, 9000);
      response.push({
        kind: "toolInvocationSerialized", toolId: "runSubagent", toolCallId: callId(),
        invocationMessage: { value: turn.sub.desc }, isComplete: true,
        toolSpecificData: { kind: "subagent", agentName: turn.sub.agent, description: turn.sub.desc, prompt: turn.sub.prompt, result: turn.sub.result },
      });
    }
    for (const tool of turn.tools ?? []) {
      c.step(2000, 60000);
      response.push({
        kind: "toolInvocationSerialized", toolId: "run_in_terminal", toolCallId: callId(),
        invocationMessage: { value: `Running \`${tool.cmd.slice(0, 60)}\`` }, isComplete: true,
        toolSpecificData: { kind: "terminal", language: "pwsh", commandLine: { original: tool.cmd } },
        resultDetails: { input: tool.cmd, output: [{ type: "text", value: tool.out }] },
      });
    }
    c.step(3000, 15000);
    response.push({ kind: "markdownContent", content: { value: turn.reply, isTrusted: false, supportThemeIcons: false } });
    return {
      requestId: `request_${uid(`${spec.key}:req:${ti}`)}`, timestamp: reqStart, modelId: `copilot/${MODEL}`,
      agent: { id: "github.copilot.editsAgent", name: "agent" },
      message: { text, parts: [{ range: { start: 0, endExclusive: text.length }, text, kind: "text" }] },
      variableData: { variables }, response,
      result: { timings: { firstProgress: 700 + Math.floor(c.r() * 2000), totalElapsed: c.t - reqStart } },
      isCanceled: false,
    };
  });
  const doc = {
    version: 3, requesterUsername: "dev", responderUsername: "GitHub Copilot", initialLocation: "panel",
    sessionId: id, creationDate: start, lastMessageDate: c.t, customTitle: spec.title, requests,
  };
  const rel = spec.repo
    ? `${workspaceDir(spec.repo)}/chatSessions/${id}.json`
    : `${VSC_USER}/globalStorage/emptyWindowChatSessions/${id}.json`;
  return { id, rel, content: JSON.stringify(doc), end: c.t };
}

export function renderApp(spec, anchor, { mirror = false } = {}) {
  const id = mirror ? cliId(spec.key) : appId(spec.key);
  const start = sessionStart(spec, anchor);
  const c = clock((mirror ? "appm:" : "app:") + spec.key, start);
  const msgs = [];
  const push = (o) => msgs.push(JSON.stringify({ ts: iso(c.t), ...o }));
  spec.turns.forEach((turn, ti) => {
    if (ti > 0) c.step(MIN, 8 * MIN);
    push({ role: "user", sender: turn.by ?? "human", text: humanText(turn, "app") });
    if (turn.sub) {
      c.step(2000, 9000);
      push({ role: "tool", tool: "task", input: { agent_type: turn.sub.agent, description: turn.sub.desc, prompt: turn.sub.prompt }, output: turn.sub.result });
    }
    for (const tool of turn.tools ?? []) {
      c.step(2000, 60000);
      push({ role: "tool", tool: "powershell", input: { command: tool.cmd }, output: tool.out });
    }
    c.step(3000, 15000);
    push({ role: "assistant", text: turn.reply });
  });
  const meta = {
    id, title: spec.title, kind: mirror ? "imported" : spec.kind ?? "project",
    project: spec.repo ? { name: spec.repo, path: `~/code/${spec.repo}` } : null,
    createdAt: iso(start), updatedAt: iso(c.t), model: spec.model ?? MODEL,
  };
  if (mirror) meta.importedFrom = { client: "copilot-cli", sessionId: id, importedAt: iso(start + 26 * HOUR) };
  if (spec.automation) meta.automation = spec.automation;
  if (spec.kind === "child") meta.coordinator = { sessionId: appId("coordinator") };
  const dir = `${APP_ROOT}/${id}`;
  return {
    id,
    files: [[`${dir}/session.json`, JSON.stringify(meta, null, 2) + "\n"], [`${dir}/messages.jsonl`, msgs.join("\n") + "\n"]],
    end: c.t,
  };
}

// Newest first, like a shell history. Holds every human CLI message, pastes included.
export function renderHistory(cliSpecs, extras, anchor) {
  const items = [];
  for (const s of cliSpecs) {
    s.turns.forEach((turn, ti) => {
      if ((turn.by ?? "human") === "human") items.push({ t: sessionStart(s, anchor) + ti * 5 * MIN, text: humanText(turn, "cli") });
    });
  }
  extras.forEach((text, i) => items.push({ t: anchor - (i * 9 + 2) * DAY + 7 * HOUR, text }));
  items.sort((a, b) => b.t - a.t);
  return {
    rel: "home/.copilot/command-history-state.json",
    content: JSON.stringify({ commandHistory: items.map((i) => i.text) }, null, 2) + "\n",
    end: items[0]?.t ?? anchor,
  };
}
