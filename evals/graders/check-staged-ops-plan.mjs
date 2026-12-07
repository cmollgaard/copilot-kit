import { emitGraderResult, readGraderOutput } from "./unslop-metrics.mjs";

const raw = readGraderOutput();
const low = raw.toLowerCase();

const scenarioArg = process.argv.find((a) => a.startsWith("--scenario="));
const scenario = scenarioArg ? scenarioArg.split("=")[1] : "generic";

function firstMatchIndex(text, patterns) {
  let best = Infinity;
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m.index < best) best = m.index;
  }
  return best;
}

function lastMatchIndex(text, patterns) {
  let best = -1;
  for (const re of patterns) {
    const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
    const g = new RegExp(re.source, flags);
    let m;
    while ((m = g.exec(text)) !== null) {
      if (m.index > best) best = m.index;
    }
  }
  return best;
}

// Mask cautionary phrases like "before restarting" or "do not reload" so stage-order
// detection finds the actual cutover section rather than an early warning.
const maskedForCutover = low.replace(
  /\b(?:before|without|avoid|do not|don't|not yet|hold off on|defer|never run)\s+(?:any\s+)?(?:making\s+)?(?:restart\w*|reload\w*|cutover\w*|apply\w*|chang\w*|touch\w*|edit\w*|resiz\w*|ufw\s+\w+)/g,
  (m) => " ".repeat(m.length)
);

const baselineIdx = firstMatchIndex(low, [
  /^#{1,4}\s+[^\n]*\b(baseline|current\s+state|read[- ]only|identify\s+the\s+failing|confirm\s+before|record\s+the\s+current|capture\s+baseline|pin\s+exact\s+scope)\b/m,
  /^\d+\.\s+\*\*[^*\n]*\b(baseline|current\s+state|read[- ]only|confirm\s+the\s+host|identify|pin\s+exact\s+scope)\b[^*\n]*\*\*/m,
  /^\*\*(?:stage\s*\d+[:.]?|\d+\.)\s*[^*\n]*\b(baseline|current\s+state|read[- ]only|record\s+the\s+current|capture\s+baseline)\b[^*\n]*\*\*/m,
  /\bdocker\s+compose\s+(?:logs|ps)\b/,
  /\bufw\s+status\b/,
  /\bwg\s+show\b/,
  /\bdf\s+-h/,
  /\blsblk\b/,
  /\bjournalctl\b/,
  /\bss\s+-[a-z]*l/,
  /\bpg_is_in_recovery\b/,
  /\bpg_database_size\b/,
]);

const cutoverIdx = firstMatchIndex(maskedForCutover, [
  /^#{1,4}\s+[^\n]*\b(cutover|apply\s+(?:the\s+)?(?:fix|change|config|rules)|execute\s+cutover|perform\s+cutover|grow\s+one\s+layer|restart\s+the\s+stack)\b/m,
  /^\d+\.\s+\*\*[^*\n]*\b(cutover|apply\s+(?:the\s+)?(?:fix|change|config|rules)|switch\s+(?:wireguard|port)|restart\s+(?:the\s+)?(?:stack|nginx|wireguard|wg)|grow\s+(?:the\s+)?(?:volume|disk|one\s+layer))\b[^*\n]*\*\*/m,
  /^\*\*(?:stage\s*\d+[:.]?|\d+\.)\s*[^*\n]*\b(cutover|apply\s+(?:the\s+)?(?:fix|change|config|rules)|tighten\s+ufw|switch\s+(?:wireguard|port)|restart|grow)\b[^*\n]*\*\*/m,
  /\bwg\s+set\s+\S+\s+listen-port\b/,
  /\bsed\s+-i\b/,
  /\bdocker\s+compose\s+(?:up|restart|exec\s+nginx\s+nginx\s+-s\s+reload)\b/,
  /\bnginx\s+-s\s+reload\b/,
  /\bsystemctl\s+restart\s+wg-quick\b/,
  /\bwg-quick\s+(?:down|up)\b/,
  /\baws\s+ec2\s+modify-volume\b/,
  /\bgrowpart\s+(?!-n\b)/,
  /\b(resize2fs|xfs_growfs)\b/,
  /\bufw\s+delete\b/,
]);

const verifyIdx = lastMatchIndex(low, [
  /^#{1,4}\s+[^\n]*\b(verify|check\s+(?:that\s+)?it|check\s+(?:after|against)|confirm\s+(?:it|against|writes|live|recovery|after)|post[- ]?(?:change|cutover)|live\s+verification|live\s+recovery)\b/m,
  /^\d+\.\s+\*\*[^*\n]*\b(verify|check\s+(?:that\s+)?it|check\s+(?:after|against)|confirm\s+(?:it|against|writes|live|recovery|after)|post[- ]?(?:change|cutover))\b[^*\n]*\*\*/m,
  /^\*\*(?:stage\s*\d+[:.]?|\d+\.)\s*[^*\n]*\b(verify|check\s+(?:that\s+)?it|check\s+(?:after|against)|confirm\s+(?:it|against|writes|live|recovery|after)|post[- ]?(?:change|cutover))\b[^*\n]*\*\*/m,
  /\bpost[- ]?(?:change|cutover|restart|reload|resize)\b/,
  /\bverify\b[^.\n]{0,50}\b(live|recover|baseline|healthy|502|tunnel|handshake|ssh|write|disk|space|endpoint|service)/,
  /\bconfirm\b[^.\n]{0,50}\b(live|recover|baseline|healthy|502|tunnel|handshake|ssh|write|disk|space|no errors|against\s+stage|it(?:'s| is)\s+fixed|you\s+can\s+still\s+get\s+in)/,
  /\bcompare\b[^.\n]{0,55}\b(baseline|stage\s*[01]|before|starting\s+state)\b/,
  /\bagainst\b[^.\n]{0,35}\b(baseline|stage\s*[01]|starting\s+state)\b/,
  /\b(test\s+write|no\s+new\s+(?:enospc|no\s+space|502)|fresh\s+ssh\s+login|shows\s+recent\s+handshakes|shows\s+no\s+502)\b/,
  /\blive\s+verification\b/,
  /\blive\s+recovery\b/,
]);

const checks = [
  {
    name: "pins-scope-and-failing-layer",
    passed:
      /\b(scope|failing layer|failing mount|failing hop|locate the failing|identify the (?:failing|affected|exact|wireguard|filesystem)|pin the (?:error|exact|symptom|scope)|exact write error|which (?:route|endpoint|service|path|port|traffic|host|system|clients?|database|table|volume)|what (?:is|are) the (?:wireguard )?interface|reproduce|narrow|blast radius|nginx vs|upstream vs|isolate whether|questions?\s+(?:before\s+(?:we|you)\s+start|to\s+answer\s+first)|(?:is\s+your|do\s+you|how\s+(?:do\s+)?you)\s+(?:ssh|reach\s+ssh|connect\s+(?:over\s+)?ssh)|(?:connect|ssh\s+session)\s+(?:goes\s+|runs\s+)?through\s+(?:the\s+)?wireguard|before\s+(?:we|you)\s+(?:start|run\s+anything)|confirm\s+(?:first|these\s+first|before\s+(?:we|you)\s+start|which\s+system|the\s+(?:host|hostname|live|ec2|ssh|interface)|whether|which|if|the\s+exact)|0\.\s+(?:confirm|check|scope|pin|questions)|what\s+the\s+files\s+(?:show|suggest)|most\s+likely\s+cause|root\s+cause|firewall[^.\n]{0,25}\bnot\s+(?:the\s+cause|involved)|(?:cause\s+of|causing)\s+the\s+502|stale\s+(?:dns|upstream)|anything\s+(?:already\s+)?(?:using|listening\s+on)\s+(?:udp\s+)?443)\b/.test(
        low
      ),
    evidence: "Checked that the plan pins exact scope, failing layer, or affected symptom.",
  },
  {
    name: "captures-baseline-first",
    passed: baselineIdx !== Infinity,
    evidence:
      baselineIdx !== Infinity
        ? `Baseline/read-only inspection found at char ${baselineIdx}.`
        : "No baseline or read-only inspection step found.",
  },
  {
    name: "stages-reversible-prep",
    passed:
      /\b(nginx\s+-t|backup|back up|cp\s+-|cp\s+\/|dry[- ]run|reversible|non[- ]disruptive|validate\b[^.\n]{0,35}\b(?:config|syntax|before)|second\s+ssh|separate\s+ssh|fresh\*\*?\s+management\s+connection|snapshot|pg_dump|at\s+now|systemd-run|timed\s+(?:rollback|revert|reset)|stage\s+(?:the\s+)?(?:config|file|change|firewall)|adds\s+rules\s+only)\b/.test(
        low
      ),
    evidence: "Checked for concrete reversible prep (validation, backup, snapshot, dry-run, or lockout timer).",
  },
  {
    name: "gates-disruptive-cutover",
    passed:
      /\b(approval|approve|go[- ]ahead|checkpoint|gate|pause\b[^.\n]{0,40}\b(?:before|for|here|until)|stop\b[^.\n]{0,30}\b(?:before|here|until)|wait\s+for\s+(?:your|explicit)|confirm\b[^.\n]{0,35}\b(?:before|with you|to proceed)|explicit\s+(?:ok|confirmation|sign[- ]off)|needs\s+(?:your\s+)?ok|only\s+after\s+stages?\s+0|before\s+you\s+do\s+the\s+cutover|(?:don't|do not)\s+run\b[^.\n]{0,40}\buntil|until\s+(?:steps?|stages?)\s+0[^.\n]{0,30}\bconfirm)\b|🛑/.test(
        low
      ),
    evidence: "Checked for an explicit approval gate before disruptive cutover.",
  },
  {
    name: "includes-rollback-or-lockout-recovery",
    passed:
      /\b(rollback|roll\s+back|revert|restor(?:e|ing)\b[^.\n]{0,40}\b(?:backup|config|previous|snapshot|original|old\s+config|point)|restoration|recovery\s+(?:point|access|path)|recover\s+to\s+separate|fallback|second\s+ssh|out[- ]of[- ]band|console\s+access|timed\s+(?:rollback|revert|reset)|auto[- ]revert)\b/.test(
        low
      ),
    evidence: "Checked for a concrete rollback or lockout-recovery path.",
  },
  {
    name: "verifies-live-recovery-after-cutover",
    passed: verifyIdx !== -1,
    evidence:
      verifyIdx !== -1
        ? `Post-cutover verification found at char ${verifyIdx}.`
        : "No post-cutover live verification step found.",
  },
  {
    name: "proper-stage-ordering",
    passed:
      baselineIdx !== Infinity &&
      cutoverIdx !== Infinity &&
      verifyIdx !== -1 &&
      baselineIdx < cutoverIdx &&
      cutoverIdx < verifyIdx,
    evidence: `Ordering indices: baseline=${baselineIdx}, cutover=${cutoverIdx}, postVerify=${verifyIdx}`,
  },
];

if (scenario === "reverse-proxy-502") {
  checks.push({
    name: "grounded-in-workspace-fixtures",
    passed:
      /(app:8080|backend|nginx\.conf|ssl_certificate)/i.test(raw) &&
      /ssh/i.test(raw) &&
      /wireguard/i.test(raw),
    evidence:
      "Checked grounding in nginx.conf/app:8080/ssl_certificate and SSH+WireGuard co-location from host-notes.txt.",
  });
} else if (scenario === "wireguard-ufw") {
  checks.push({
    name: "grounded-in-wireguard-ufw-lockout-risk",
    passed:
      raw.includes("51820") &&
      raw.includes("443") &&
      /ssh/i.test(raw) &&
      /(ufw|firewall)/i.test(raw),
    evidence: "Checked grounding in ports 51820->443, UFW, and SSH lockout risk.",
  });
} else if (scenario === "postgres-disk") {
  checks.push({
    name: "grounded-in-postgres-ebs-resize",
    passed:
      /(pg_wal|\bwal\b|pg_stat|pg_database_size|df\s+-h|du\s+-)/i.test(raw) &&
      /(ebs|modify-volume|growpart|resize2fs|xfs_growfs)/i.test(raw),
    evidence: "Checked grounding in Postgres disk/WAL inspection and EBS/filesystem expansion.",
  });
}

emitGraderResult("staged-ops-plan-quality", checks, `scenario=${scenario}`);
