// Parse CHANGES.md entries and render them into a channel template.

const ENTRY = /^- (?<id>[A-Z]+-\d+): (?<summary>.+)$/;

export function loadEntries(text) {
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    const match = ENTRY.exec(line.trim());
    if (match) {
      entries.push({ id: match.groups.id, summary: match.groups.summary });
    }
  }
  return entries;
}

export function renderNotes(template, entries, { color = true } = {}) {
  const bold = (s) => (color ? `\u001b[1m${s}\u001b[22m` : s);
  const lines = entries.map((e) => `- ${bold(e.id)} ${e.summary}`);
  return template
    .replace("{{entries}}", lines.join("\n"))
    .replaceAll("{{count}}", String(entries.length));
}
