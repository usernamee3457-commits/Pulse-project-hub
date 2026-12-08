/**
 * Database check: exercises the hub's SQLite layer directly.
 *
 * Runs on the same Node major as the deployed image, because the database is
 * Node's own `node:sqlite` module. Asserts the schema constraints, the audit
 * triggers, the overview view, the full-text index, revisioning, the one-time
 * import of old JSON snapshots, and that data survives a reopen.
 *
 *   node scripts/db-check.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openHubDb } from '../server/db.js';

const quiet = { log() {}, warn() {} };
let failures = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL  ${name} — ${error instanceof Error ? error.message : error}`);
  }
}

const temp = () => mkdtempSync(join(tmpdir(), 'pulse-db-'));

const iso = (minutesAgo) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

function sampleHub() {
  return {
    tasks: [
      {
        id: 't1',
        name: 'Draft proposal',
        owner: 'Sam',
        due: '2026-01-05',
        priority: 'High',
        done: false,
        createdAt: iso(60),
      },
      {
        id: 't2',
        name: 'Kickoff call',
        owner: 'Sam',
        due: '2025-12-01',
        priority: 'Low',
        done: true,
        createdAt: iso(90),
      },
      {
        id: 't3',
        name: 'Send invoice',
        owner: 'Alex',
        due: '',
        priority: 'Medium',
        done: false,
        createdAt: iso(30),
      },
    ],
    messages: [
      { id: 'm1', author: 'Sam', body: 'The quarterly report is ready for review', createdAt: iso(50) },
      { id: 'm2', author: 'Alex', body: 'Invoice sent to the client this morning', createdAt: iso(20) },
    ],
    videos: [
      { id: 'v1', url: 'https://www.youtube.com/watch?v=abc12345678', createdAt: iso(40) },
      { id: 'v2', url: 'https://example.com/clip.mp4', createdAt: iso(10) },
    ],
  };
}

/* -------------------------------------------------------------------------- */

const dir = temp();
const db = openHubDb(dir, { logger: quiet });

check('database file is created on first open', () => {
  assert.equal(existsSync(db.file), true);
});

check('a fresh hub reads empty at revision 1', () => {
  const hub = db.readHub();
  assert.deepEqual(hub.tasks, []);
  assert.deepEqual(hub.messages, []);
  assert.deepEqual(hub.videos, []);
  assert.equal(hub.revision, 1);
});

check('a fresh safety profile is the teen default', () => {
  const safety = db.readSafety();
  assert.deepEqual(safety.state, { ageBand: 'teen', strikes: 0, blockedUntil: null, removed: false });
  assert.deepEqual(safety.events, []);
});

check('writing the hub stores every row', () => {
  const saved = db.writeHub(sampleHub());
  assert.equal(saved.tasks.length, 3);
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.videos.length, 2);
});

check('tasks round-trip with a real boolean and timestamps', () => {
  const hub = db.readHub();
  const kickoff = hub.tasks.find((task) => task.id === 't2');
  assert.equal(kickoff.done, true);
  assert.equal(typeof kickoff.done, 'boolean');
  assert.equal(kickoff.due, '2025-12-01');
  assert.match(kickoff.createdAt, /^\d{4}-\d{2}-\d{2}T/);
});

check('task order follows the array the client sent', () => {
  const names = db.readHub().tasks.map((task) => task.name);
  assert.deepEqual(names, ['Draft proposal', 'Kickoff call', 'Send invoice']);
});

check('messages come back oldest first, like the chat panel expects', () => {
  const authors = db.readHub().messages.map((message) => message.author);
  assert.deepEqual(authors, ['Sam', 'Alex']);
});

check('video providers are derived from the link', () => {
  const providers = db.readHub().videos.map((video) => video.provider).sort();
  assert.deepEqual(providers, ['file', 'youtube']);
});

check('the revision advances with each write', () => {
  const before = db.readHub().revision;
  db.writeHub(sampleHub());
  assert.equal(db.readHub().revision, before + 1);
});

check('rewriting the same hub does not duplicate rows', () => {
  const hub = db.readHub();
  assert.equal(hub.tasks.length, 3);
  assert.equal(hub.messages.length, 2);
  assert.equal(hub.videos.length, 2);
});

check('triggers recorded the activity automatically', () => {
  const kinds = db.activity(50).map((entry) => entry.kind);
  assert.ok(kinds.includes('task.added'), 'expected a task.added entry');
  assert.ok(kinds.includes('message.posted'), 'expected a message.posted entry');
  assert.ok(kinds.includes('video.added'), 'expected a video.added entry');
});

check('the overview view counts what the panel shows', () => {
  const stats = db.stats();
  assert.equal(stats.tasks, 3);
  assert.equal(stats.completed, 1);
  assert.equal(stats.messages, 2);
  assert.equal(stats.videos, 2);
  assert.equal(stats.high_open, 1);
  assert.equal(stats.engine, 'sqlite');
  assert.equal(typeof stats.overdue, 'number');
});

check('completing a task is logged as done, not edited', () => {
  const hub = db.readHub();
  hub.tasks[0].done = true;
  db.writeHub(hub);
  const kinds = db.activity(5).map((entry) => entry.kind);
  assert.ok(kinds.includes('task.done'), `expected task.done, saw ${kinds.join(', ')}`);
});

check('removing a task from the array deletes its row', () => {
  const hub = db.readHub();
  hub.tasks = hub.tasks.filter((task) => task.id !== 't3');
  db.writeHub(hub);
  assert.equal(db.readHub().tasks.length, 2);
  const kinds = db.activity(5).map((entry) => entry.kind);
  assert.ok(kinds.includes('task.removed'), `expected task.removed, saw ${kinds.join(', ')}`);
});

check('full-text search finds words inside chat messages', () => {
  const hits = db.searchMessages('invoice');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'm2');
});

check('search survives punctuation and empty input', () => {
  assert.deepEqual(db.searchMessages(''), []);
  assert.doesNotThrow(() => db.searchMessages('report "ready" *'));
});

check('safety writes round-trip through the database', () => {
  const saved = db.writeSafety({ ageBand: 'kid', strikes: 2, blockedUntil: 1_800_000_000_000, removed: false });
  assert.equal(saved.state.ageBand, 'kid');
  assert.equal(saved.state.strikes, 2);
  assert.equal(saved.state.blockedUntil, 1_800_000_000_000);
  assert.equal(db.readSafety().state.strikes, 2);
});

check('an invalid age band falls back instead of throwing', () => {
  const saved = db.writeSafety({ ageBand: 'toddler', strikes: -5, blockedUntil: 'nope', removed: true });
  assert.equal(saved.state.ageBand, 'teen');
  assert.equal(saved.state.strikes, 0);
  assert.equal(saved.state.blockedUntil, null);
  assert.equal(saved.state.removed, true);
});

check('review events are newest first and count toward strikes history', () => {
  db.addSafetyEvent({ reason: 'blocked word in chat', surface: 'chat' });
  db.addSafetyEvent({ reason: 'unsafe video link', surface: 'video' });
  const events = db.readSafety().events;
  assert.equal(events.length, 2);
  assert.equal(events[0].reason, 'unsafe video link');
  assert.equal(events[0].surface, 'video');
});

check('the review log is capped instead of growing forever', () => {
  for (let index = 0; index < 40; index += 1) {
    db.addSafetyEvent({ reason: `event ${index}`, surface: 'chat' });
  }
  assert.equal(db.readSafety().events.length, 25);
  assert.equal(db.stats().safety_events, 25);
});

check('the schema rejects an unknown priority', () => {
  assert.throws(() =>
    db.writeHub({
      tasks: [{ id: 'bad', name: 'Bad row', owner: 'Sam', due: '', priority: 'Urgent', done: false }],
      messages: [],
      videos: [],
    }),
  );
});

check('the schema rejects an impossible date', () => {
  assert.throws(() =>
    db.writeHub({
      tasks: [{ id: 'bad2', name: 'Bad date', owner: 'Sam', due: '2026-13-99', priority: 'High', done: false }],
      messages: [],
      videos: [],
    }),
  );
});

check('a rejected write leaves the previous data intact', () => {
  const hub = db.readHub();
  assert.equal(hub.tasks.length, 2);
});

check('data survives closing and reopening the file', () => {
  const before = db.readHub();
  db.close();
  const reopened = openHubDb(dir, { logger: quiet });
  const after = reopened.readHub();
  assert.equal(after.tasks.length, before.tasks.length);
  assert.equal(after.messages.length, before.messages.length);
  assert.equal(reopened.readSafety().events.length, 25);
  reopened.close();
});

/* -------------------------------------------------------------------------- */
/* One-time import of the JSON snapshots written before the database existed  */
/* -------------------------------------------------------------------------- */

check('old JSON snapshots are imported once, then left alone', () => {
  const legacyDir = temp();
  writeFileSync(
    join(legacyDir, 'hub.json'),
    JSON.stringify({
      tasks: [{ id: 'L1', name: 'Legacy task', owner: 'Old', due: '2026-02-02', priority: 'High', done: false, createdAt: iso(200) }],
      messages: [{ id: 'L2', author: 'Old', body: 'Legacy message', createdAt: iso(190) }],
      videos: [{ id: 'L3', url: 'https://vimeo.com/123456', createdAt: iso(180) }],
      revision: 9,
    }),
  );
  writeFileSync(
    join(legacyDir, 'safety.json'),
    JSON.stringify({
      state: { ageBand: 'kid', strikes: 1, blockedUntil: null, removed: false },
      events: [{ id: 'E1', reason: 'legacy event', surface: 'chat', createdAt: iso(170) }],
      revision: 4,
    }),
  );

  const imported = openHubDb(legacyDir, { logger: quiet });
  const hub = imported.readHub();
  assert.equal(hub.tasks.length, 1);
  assert.equal(hub.tasks[0].name, 'Legacy task');
  assert.equal(hub.messages[0].body, 'Legacy message');
  assert.equal(hub.videos[0].provider, 'vimeo');
  assert.equal(imported.readSafety().state.ageBand, 'kid');
  assert.equal(imported.readSafety().events[0].reason, 'legacy event');
  imported.close();

  const second = openHubDb(legacyDir, { logger: quiet });
  assert.equal(second.readHub().tasks.length, 1, 'import must not run twice');
  second.close();
});

/* -------------------------------------------------------------------------- */

console.log('');
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('all database checks passed');
