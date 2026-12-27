import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Outbox } from '../outbox/store.mjs';

const windows = { skip: process.platform !== 'win32' };
const target = { destination: 'fixture', peer: 'verified-host', code: '123abc' };

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'voice-outbox-test-'));
  const file = join(directory, 'test.sqlite');
  const stores = [];
  const open = () => {
    const db = new Outbox(file);
    stores.push(db);
    return db;
  };
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(directory, { recursive: true });
  });
  return { db: open(), file, open };
}

test('an approved message survives restart under Windows user protection and has no expiry', windows, t => {
  const { db, file, open } = fixture(t);
  const text = 'Synthetic approved text: \u00d8resund';
  const { id } = db.approve(target, text);
  const bytes = readFileSync(file);
  assert.ok(!bytes.includes(Buffer.from(text)) && !bytes.includes(Buffer.from(text, 'utf16le')));
  assert.ok(!bytes.includes(target.peer));
  t.mock.timers.enable({ apis: ['Date'] });
  t.mock.timers.tick(366 * 86_400_000);
  const reopened = open();
  assert.deepEqual(reopened.read(id), { id, target, text });
  assert.deepEqual(reopened.waiting().map(row => row.id), [id]);
  assert.doesNotMatch(JSON.stringify(reopened.list()), /Synthetic|verified-host/);
});

test('two consumers cannot double send, overtake a predecessor or undo cancellation', windows, async t => {
  const { db, open } = fixture(t);
  const second = open();
  const a = db.approve(target, 'First');
  const b = db.approve(target, 'Second');
  const c = db.approve({ ...target, destination: 'separate' }, 'Independent');
  const sent = [];
  const ack = Promise.withResolvers();
  const send = id => { sent.push(id); return ack.promise; };
  const inflight = db.dispatch(a, send);
  assert.equal(await second.dispatch(a, send), 'sending');
  assert.throws(() => second.cancel(a.id, 'waiting'), /changed/);
  assert.equal(await second.dispatch(b, send), 'waiting');
  assert.equal(await second.dispatch(c, () => 'queued'), 'queued');
  assert.throws(() => db.read(c.id), /no longer/);
  ack.resolve('started');
  assert.equal(await inflight, 'started');
  assert.deepEqual(second.waiting().map(row => row.id), [b.id]);
  db.cancel(b.id, 'waiting');
  assert.equal(await second.dispatch(b, send), 'cancelled');
  assert.deepEqual(sent, [a.id]);
});

test('a crash beyond the dispatch boundary requires a chat check, never a retry', windows, async t => {
  const { db, file } = fixture(t);
  const first = db.approve(target, 'Possibly dispatched');
  const next = db.approve(target, 'Hold this one');
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { Outbox } from '${new URL('../outbox/store.mjs', import.meta.url)}';
    const outbox = new Outbox(process.argv[1]);
    await outbox.dispatch({ id: process.argv[2] }, () => process.exit(0));
    process.exit(1);
  `, file, first.id], { windowsHide: true, timeout: 10_000 });
  assert.equal(db.list().find(row => row.id === first.id).state, 'uncertain');
  assert.deepEqual(db.waiting(), []);
  assert.equal(await db.dispatch(first, () => assert.fail('replayed')), 'uncertain');
  assert.throws(() => db.cancel(first.id, 'waiting'), /changed/);
  db.cancel(first.id, 'uncertain');
  assert.deepEqual(db.waiting().map(row => row.id), [next.id]);
});

test('a recycled sender PID cannot leave a claim stuck or reactivate it', windows, async t => {
  const { db, file } = fixture(t);
  const sent = db.approve(target, 'Old process');
  const checking = db.approve({ ...target, peer: null }, 'Not dispatched', true);
  const next = db.approve(target, 'After checking');
  const previous = new DatabaseSync(file);
  try {
    previous.prepare("UPDATE messages SET state = 'sending' WHERE id = ?").run(sent.id);
    previous.prepare('UPDATE messages SET owner = ? WHERE id IN (?, ?)').run(`${process.pid}/1`, sent.id, checking.id);
  } finally {
    previous.close();
  }
  const items = db.list();
  assert.equal(items.find(row => row.id === sent.id).state, 'uncertain');
  const review = items.find(row => row.id === checking.id);
  assert.equal(review.state, 'review');
  assert.equal(await db.dispatch(review, () => assert.fail('old connection reused')), 'review');
  assert.deepEqual(db.waiting(), []);
  db.cancel(sent.id, 'uncertain');
  db.cancel(checking.id, 'review');
  assert.deepEqual(db.waiting().map(row => row.id), [next.id]);
});

test('a late delivery keeps its receipt even after twenty newer approvals finish', windows, async t => {
  const { db } = fixture(t);
  const delayed = db.approve(target, 'Delayed');
  for (let i = 0; i < 20; i++) {
    const other = db.approve({ ...target, destination: 'other' }, `Other ${i}`);
    await db.dispatch(other, () => 'queued');
  }
  await db.dispatch(delayed, () => 'started');
  const receipts = db.list();
  assert.equal(receipts.length, 20);
  assert.equal(receipts[0].id, delayed.id);
  assert.equal(db.status(delayed.id), 'started');
});
