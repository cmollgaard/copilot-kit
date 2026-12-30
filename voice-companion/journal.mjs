import { basename, dirname, sep } from 'node:path';

// The SDK journals blob bytes even with infinite sessions off. Give each tool-free
// session its own text-only filesystem, never backed by the user's Copilot profile.
export function memoryJournal() {
  const entries = new Map();
  const get = path => {
    const entry = entries.get(path);
    if (!entry) throw Object.assign(new Error('Missing journal entry.'), { code: 'ENOENT' });
    return entry;
  };
  function write(path, content) {
    const parent = dirname(path);
    if (parent !== path && !entries.has(parent)) write(parent, null);
    const now = new Date().toISOString();
    entries.set(path, { content, mtime: now, birthtime: entries.get(path)?.birthtime ?? now });
  }
  function children(path) {
    get(path);
    return [...entries].filter(([name]) => name !== path && dirname(name) === path)
      .map(([name, entry]) => ({ name: basename(name), type: entry.content === null ? 'directory' : 'file' }));
  }
  function remove(path, recursive, force) {
    if (!force) get(path);
    const descendants = [...entries.keys()].filter(name => name.startsWith(path + sep));
    if (!recursive && descendants.length) throw new Error('Journal directory not empty.');
    for (const name of descendants) entries.delete(name);
    entries.delete(path);
  }
  return {
    readFile: path => get(path).content,
    writeFile: write,
    appendFile: (path, text) => write(path, (entries.get(path)?.content ?? '') + text),
    exists: path => entries.has(path),
    stat(path) {
      const { content, mtime, birthtime } = get(path);
      return { isFile: content !== null, isDirectory: content === null, size: Buffer.byteLength(content ?? ''), mtime, birthtime };
    },
    mkdir(path) { if (!entries.has(path)) write(path, null); },
    readdir: path => children(path).map(item => item.name),
    readdirWithTypes: children,
    rm: remove,
    rename(from, to) {
      get(from);
      for (const [path, entry] of [...entries]) {
        if (path === from || path.startsWith(from + sep)) {
          entries.set(to + path.slice(from.length), entry);
          entries.delete(path);
        }
      }
    },
    clear() { entries.clear(); },
  };
}
