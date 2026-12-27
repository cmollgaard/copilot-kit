import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { UserError } from '../routing.mjs';
import { protect, senderIdentity, unprotect } from './windows.mjs';

let sender;

function localFile() {
  const root = process.env.LOCALAPPDATA;
  if (process.platform !== 'win32' || !/^[a-z]:\\/i.test(root)) {
    throw new UserError('The protected outbox needs Windows local application data.');
  }
  const directory = join(root, 'copilot-kit', 'voice-companion');
  const repo = join(import.meta.dirname, '..', '..');
  const app = existsSync(join(repo, '.git')) ? repo : join(import.meta.dirname, '..');
  const file = join(directory, 'outbox.sqlite');
  const existing = [file, directory].find(existsSync);
  const location = relative(app, existing ? realpathSync(existing) : directory);
  if (!isAbsolute(location) && location !== '..' && !location.startsWith(`..${sep}`)) {
    throw new UserError('The Windows outbox must be outside the companion checkout.');
  }
  mkdirSync(directory, { recursive: true });
  return file;
}

// A blocked or uncertain predecessor must not be overtaken by a later online send.
const first = `NOT EXISTS (
  SELECT 1 FROM messages AS older WHERE older.destination = messages.destination
  AND older.seq < messages.seq AND older.payload IS NOT NULL
)`;

export class Outbox {
  #db;

  constructor(file = localFile()) {
    sender ??= senderIdentity(process.pid);
    this.#db = new DatabaseSync(file, { timeout: 5_000 });
    this.#db.exec(`
      PRAGMA synchronous = FULL;
      PRAGMA secure_delete = ON;
      CREATE TABLE IF NOT EXISTS messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, destination TEXT NOT NULL,
        code TEXT NOT NULL, state TEXT NOT NULL, owner TEXT, payload BLOB, receipt INTEGER
      );
      CREATE INDEX IF NOT EXISTS pending ON messages(destination, seq) WHERE payload IS NOT NULL;
    `);
  }

  close() { this.#db.close(); }

  approve(target, text, online = false) {
    const id = randomUUID();
    const payload = protect({ id, target, text });
    // An unverified peer may receive this message only on the original, still-open connection.
    const state = target.peer ? 'waiting' : online ? 'checking' : 'review';
    this.#db.prepare('INSERT INTO messages(id, destination, code, state, payload, owner) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, target.destination, target.code, state, payload, state === 'checking' ? sender : null);
    return { id, state };
  }

  status(id) {
    return this.#db.prepare('SELECT state FROM messages WHERE id = ?').get(id)?.state ?? 'cancelled';
  }

  list() {
    for (const { owner } of this.#db.prepare('SELECT DISTINCT owner FROM messages WHERE owner IS NOT NULL').all()) {
      if (owner === sender || senderIdentity(Number(owner.split('/')[0])) === owner) continue;
      this.#db.prepare(`UPDATE messages SET owner = NULL,
        state = CASE WHEN state = 'sending' THEN 'uncertain' ELSE 'review' END WHERE owner = ?`).run(owner);
    }
    return this.#db.prepare(`SELECT id, code, state, state = 'waiting' AND NOT ${first} AS blocked
      FROM messages ORDER BY receipt IS NULL DESC, receipt DESC, seq DESC`).all();
  }

  waiting() {
    return this.#db.prepare(`SELECT id FROM messages WHERE state = 'waiting' AND ${first} ORDER BY seq`).all();
  }

  read(id) {
    const row = this.#db.prepare('SELECT destination, payload FROM messages WHERE id = ?').get(id);
    if (!row?.payload) throw new UserError('This outbox item is no longer available.');
    const item = unprotect(row.payload);
    if (item.id !== id || item.target.destination !== row.destination) throw new UserError('Outbox item changed.');
    return item;
  }

  hold(id) {
    this.#db.prepare("UPDATE messages SET state = 'review', owner = NULL WHERE id = ? AND state IN ('waiting','checking')").run(id);
  }

  cancel(id, state) {
    if (!['waiting', 'checking', 'review', 'uncertain'].includes(state) ||
        !this.#db.prepare('DELETE FROM messages WHERE id = ? AND state = ?').run(id, state).changes) {
      throw new UserError('The outbox item changed. Check its status before continuing.');
    }
  }

  async dispatch({ id, state = 'waiting' }, send) {
    // Commit the one-way transition BEFORE the socket write. Never reclaim a possible dispatch.
    const claim = this.#db.prepare(`UPDATE messages SET state = 'sending', owner = ?
      WHERE id = ? AND state = ? AND (state = 'waiting' OR (state = 'checking' AND owner = ?)) AND ${first}`);
    if (!claim.run(sender, id, state, sender).changes) {
      if (state === 'checking') this.hold(id);
      return this.status(id);
    }
    try {
      const result = await send(id);
      if (result !== 'queued' && result !== 'started') throw new UserError('Delivery unconfirmed. Check the chat.');
      this.#db.prepare(`UPDATE messages SET state = ?, owner = NULL, payload = NULL,
        receipt = (SELECT COALESCE(MAX(receipt), 0) + 1 FROM messages) WHERE id = ?`).run(result, id);
      this.#db.exec('DELETE FROM messages WHERE receipt <= (SELECT MAX(receipt) - 20 FROM messages)');
      return result;
    } catch (error) {
      this.#db.prepare("UPDATE messages SET state = 'uncertain', owner = NULL WHERE id = ? AND state = 'sending'").run(id);
      throw error;
    }
  }
}
