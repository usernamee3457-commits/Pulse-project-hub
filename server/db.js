/**
 * The hub's database.
 *
 * SQLite, built into Node itself (node:sqlite), so there is nothing to install,
 * no server to run, no account to create and no SQL for the owner to paste
 * anywhere: the app opens its own database file on first boot.
 *
 * The schema is deliberately more than a blob store — typed columns with
 * constraints, indices for the queries the hub actually runs, triggers that
 * write an audit trail, a view that answers the overview panel, and a
 * full-text index over chat. Old JSON snapshots are imported once so nothing
 * written before the switch is lost.
 *
 * Every function here is synchronous (DatabaseSync) but returns plain values,
 * so the HTTP layer can await them without caring.
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const SCHEMA_VERSION = 1;
const ACTIVITY_KEEP = 500;
const EVENT_KEEP = 25;

/* -------------------------------------------------------------------------- */
/* Schema                                                                     */
/* -------------------------------------------------------------------------- */

const TABLES = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  owner      TEXT NOT NULL DEFAULT 'Unassigned' CHECK (length(owner) BETWEEN 1 AND 80),
  due        TEXT NOT NULL DEFAULT '' CHECK (
               due = ''
               OR (due GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND date(due) = due)
             ),
  priority   TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('High','Medium','Low')),
  done       INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0,1)),
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_open_due ON tasks(done, due);
CREATE INDEX IF NOT EXISTS tasks_owner    ON tasks(owner);
CREATE INDEX IF NOT EXISTS tasks_position ON tasks(position);

CREATE TABLE IF NOT EXISTS messages (
  id         TEXT PRIMARY KEY,
  author     TEXT NOT NULL DEFAULT 'Guest' CHECK (length(author) BETWEEN 1 AND 80),
  body       TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1200),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_recent ON messages(created_at DESC);

CREATE TABLE IF NOT EXISTS videos (
  id         TEXT PRIMARY KEY,
  url        TEXT NOT NULL CHECK (url LIKE 'http://%' OR url LIKE 'https://%'),
  provider   TEXT NOT NULL DEFAULT 'other' CHECK (provider IN ('youtube','vimeo','file','other')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS videos_recent ON videos(created_at DESC);

CREATE TABLE IF NOT EXISTS safety_state (
  id            TEXT PRIMARY KEY CHECK (id = 'shared'),
  age_band      TEXT NOT NULL DEFAULT 'teen' CHECK (age_band IN ('kid','teen','adult')),
  strikes       INTEGER NOT NULL DEFAULT 0 CHECK (strikes BETWEEN 0 AND 99),
  blocked_until INTEGER,
  removed       INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0,1)),
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS safety_events (
  id         TEXT PRIMARY KEY,
  reason     TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 120),
  surface    TEXT NOT NULL CHECK (length(surface) BETWEEN 1 AND 32),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS safety_events_recent ON safety_events(created_at DESC);

CREATE TABLE IF NOT EXISTS activity_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_recent ON activity_log(created_at DESC);

CREATE VIEW IF NOT EXISTS task_stats AS
SELECT
  (SELECT COUNT(*) FROM tasks)                                                AS tasks,
  (SELECT COUNT(*) FROM tasks WHERE done = 1)                                 AS completed,
  (SELECT COUNT(*) FROM tasks WHERE done = 0 AND due <> '' AND due < date('now')) AS overdue,
  (SELECT COUNT(*) FROM tasks WHERE done = 0 AND due <> ''
     AND due BETWEEN date('now') AND date('now','+7 day'))                    AS due_soon,
  (SELECT COUNT(*) FROM tasks WHERE priority = 'High' AND done = 0)           AS high_open,
  (SELECT COUNT(*) FROM messages)                                             AS messages,
  (SELECT COUNT(*) FROM videos)                                               AS videos,
  (SELECT COUNT(*) FROM safety_events)                                        AS safety_events,
  (SELECT COUNT(*) FROM activity_log)                                         AS activity;
`;

/* Triggers keep the audit trail and the full-text index in step with the rows,
   so no code path can write data and forget to record it. */
const TRIGGERS = `
CREATE TRIGGER IF NOT EXISTS tasks_activity_insert AFTER INSERT ON tasks
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('task.added', substr(NEW.name, 1, 120), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS tasks_activity_update AFTER UPDATE ON tasks
WHEN NEW.name <> OLD.name OR NEW.owner <> OLD.owner OR NEW.due <> OLD.due
  OR NEW.priority <> OLD.priority OR NEW.done <> OLD.done
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES (
    CASE
      WHEN NEW.done <> OLD.done AND NEW.done = 1 THEN 'task.done'
      WHEN NEW.done <> OLD.done THEN 'task.reopened'
      ELSE 'task.edited'
    END,
    substr(NEW.name, 1, 120),
    strftime('%Y-%m-%dT%H:%M:%fZ','now')
  );
END;

CREATE TRIGGER IF NOT EXISTS tasks_activity_delete AFTER DELETE ON tasks
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('task.removed', substr(OLD.name, 1, 120), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS messages_activity_insert AFTER INSERT ON messages
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('message.posted', substr(NEW.author, 1, 80), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS messages_activity_delete AFTER DELETE ON messages
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('message.removed', substr(OLD.author, 1, 80), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS videos_activity_insert AFTER INSERT ON videos
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('video.added', substr(NEW.url, 1, 120), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS videos_activity_delete AFTER DELETE ON videos
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('video.removed', substr(OLD.url, 1, 120), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS safety_activity_insert AFTER INSERT ON safety_events
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('safety.' || NEW.surface, substr(NEW.reason, 1, 120), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TRIGGER IF NOT EXISTS safety_state_activity AFTER UPDATE ON safety_state
BEGIN
  INSERT INTO activity_log(kind, detail, created_at)
  VALUES ('safety.profile', NEW.age_band || ' / ' || NEW.strikes || ' strikes', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;
`;

/* Full text over chat. If the bundled SQLite was built without FTS5 the open
   still succeeds and search falls back to LIKE. */
const FTS = `
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts
  USING fts5(body, content='messages', content_rowid='rowid', tokenize='porter unicode61');

CREATE TRIGGER IF NOT EXISTS messages_fts_insert AFTER INSERT ON messages
BEGIN
  INSERT INTO messages_fts(rowid, body) VALUES (NEW.rowid, NEW.body);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_delete AFTER DELETE ON messages
BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', OLD.rowid, OLD.body);
END;

CREATE TRIGGER IF NOT EXISTS messages_fts_update AFTER UPDATE ON messages
BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, body) VALUES ('delete', OLD.rowid, OLD.body);
  INSERT INTO messages_fts(rowid, body) VALUES (NEW.rowid, NEW.body);
END;
`;

/* Ordered migrations. Version 1 is the baseline above; later changes append a
   step here and bump SCHEMA_VERSION, so an existing database file is upgraded
   in place instead of being thrown away. */
const MIGRATIONS = [];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const nowIso = () => new Date().toISOString();

function providerOf(url) {
  let host = '';
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return 'other';
  }
  if (/(^|\.)youtube\.com$|(^|\.)youtu\.be$/.test(host)) return 'youtube';
  if (/(^|\.)vimeo\.com$/.test(host)) return 'vimeo';
  if (/\.(mp4|webm|ogg|ogv|mov|m4v)$/.test(host)) return 'file';
  return 'file';
}

function asBool(value) {
  return Boolean(value);
}

function taskRow(row) {
  return {
    id: row.id,
    name: row.name,
    owner: row.owner,
    due: row.due,
    priority: row.priority,
    done: asBool(row.done),
    createdAt: row.created_at,
  };
}

function messageRow(row) {
  return { id: row.id, author: row.author, body: row.body, createdAt: row.created_at };
}

function videoRow(row) {
  return { id: row.id, url: row.url, provider: row.provider, createdAt: row.created_at };
}

function eventRow(row) {
  return { id: row.id, reason: row.reason, surface: row.surface, createdAt: row.created_at };
}

/** FTS5 treats punctuation as syntax; quoting each term keeps a search literal. */
function ftsQuery(text) {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .map((term) => `"${term.replace(/"/g, '')}"`)
    .join(' ');
}

/* -------------------------------------------------------------------------- */
/* Opening                                                                    */
/* -------------------------------------------------------------------------- */

export function openHubDb(dir, { logger = console } = {}) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'pulse-hub.db');
  const db = new DatabaseSync(file);

  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('PRAGMA busy_timeout = 3000');

  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(TABLES);
    db.exec(TRIGGERS);
    db.exec(
      `INSERT INTO meta(key, value) VALUES ('schema_version', '${SCHEMA_VERSION}')
       ON CONFLICT(key) DO NOTHING`,
    );
    db.exec(
      `INSERT INTO meta(key, value) VALUES ('hub_revision', '1') ON CONFLICT(key) DO NOTHING`,
    );
    db.exec(
      `INSERT INTO meta(key, value) VALUES ('safety_revision', '1') ON CONFLICT(key) DO NOTHING`,
    );
    db.exec(
      `INSERT INTO safety_state(id, age_band, strikes, blocked_until, removed, updated_at)
       VALUES ('shared', 'teen', 0, NULL, 0, '${nowIso()}') ON CONFLICT(id) DO NOTHING`,
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let fts = true;
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec(FTS);
    db.exec('COMMIT');
  } catch {
    db.exec('ROLLBACK');
    fts = false;
    logger.warn?.('full-text search unavailable; falling back to LIKE');
  }

  // Upgrade an existing file in place.
  const version = Number(readMeta('schema_version') || SCHEMA_VERSION);
  for (let step = version; step < SCHEMA_VERSION; step += 1) {
    const migrate = MIGRATIONS[step];
    if (!migrate) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      migrate(db);
      db.exec(`UPDATE meta SET value = '${step + 1}' WHERE key = 'schema_version'`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function readMeta(key) {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  function bump(key) {
    db.prepare('UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = ?').run(key);
    return Number(readMeta(key) || 1);
  }

  function prune() {
    db.exec(
      `DELETE FROM activity_log WHERE id NOT IN (SELECT id FROM activity_log ORDER BY id DESC LIMIT ${ACTIVITY_KEEP})`,
    );
    db.exec(
      `DELETE FROM safety_events WHERE id NOT IN (SELECT id FROM safety_events ORDER BY created_at DESC, rowid DESC LIMIT ${EVENT_KEEP})`,
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Import of the pre-database JSON snapshots                              */
  /* ---------------------------------------------------------------------- */

  function importLegacy() {
    if (readMeta('legacy_imported') === '1') return;
    let imported = 0;

    const readJson = (name) => {
      try {
        return JSON.parse(readFileSync(join(dir, name), 'utf8'));
      } catch {
        return null;
      }
    };

    const hub = readJson('hub.json');
    if (hub && (Array.isArray(hub.tasks) || Array.isArray(hub.messages))) {
      const tasks = Array.isArray(hub.tasks) ? hub.tasks : [];
      const messages = Array.isArray(hub.messages) ? hub.messages : [];
      const videos = Array.isArray(hub.videos) ? hub.videos : [];
      if (tasks.length + messages.length + videos.length > 0) {
        writeHub({
          tasks: tasks.map((task) => ({
            id: String(task.id || randomUUID()),
            name: String(task.name || '').slice(0, 160),
            owner: String(task.owner || 'Unassigned').slice(0, 80) || 'Unassigned',
            due: /^\d{4}-\d{2}-\d{2}$/.test(String(task.due || '')) ? String(task.due) : '',
            priority: ['High', 'Medium', 'Low'].includes(task.priority) ? task.priority : 'Medium',
            done: Boolean(task.done),
            createdAt: task.createdAt || nowIso(),
          })).filter((task) => task.name.length > 0),
          messages: messages.map((message) => ({
            id: String(message.id || randomUUID()),
            author: String(message.author || 'Guest').slice(0, 80) || 'Guest',
            body: String(message.body || '').slice(0, 1200),
            createdAt: message.createdAt || nowIso(),
          })).filter((message) => message.body.trim().length > 0),
          videos: videos.map((video) => ({
            id: String(video.id || randomUUID()),
            url: /^https?:\/\//i.test(String(video.url || '')) ? String(video.url) : '',
            createdAt: video.createdAt || nowIso(),
          })).filter((video) => video.url.length > 0),
        });
        imported += tasks.length + messages.length + videos.length;
      }
    }

    const safety = readJson('safety.json');
    if (safety && safety.state) {
      writeSafety({
        ageBand: safety.state.ageBand,
        strikes: safety.state.strikes,
        blockedUntil: safety.state.blockedUntil,
        removed: safety.state.removed,
      });
      if (Array.isArray(safety.events)) {
        for (const event of safety.events.slice(0, EVENT_KEEP)) {
          addSafetyEvent({ reason: event.reason, surface: event.surface });
        }
      }
      imported += 1;
    }

    db.prepare(`INSERT INTO meta(key, value) VALUES ('legacy_imported', '1')
                ON CONFLICT(key) DO UPDATE SET value = '1'`).run();
    if (imported > 0) logger.log?.(`imported ${imported} legacy records into the database`);
  }

  /* ---------------------------------------------------------------------- */
  /* Hub: tasks, chat, video links                                          */
  /* ---------------------------------------------------------------------- */

  function readHub() {
    const tasks = db
      .prepare('SELECT * FROM tasks ORDER BY position ASC, created_at ASC')
      .all()
      .map(taskRow);
    const messages = db
      .prepare('SELECT * FROM messages ORDER BY created_at ASC, rowid ASC')
      .all()
      .map(messageRow);
    const videos = db
      .prepare('SELECT * FROM videos ORDER BY created_at DESC, rowid DESC')
      .all()
      .map(videoRow);
    return { tasks, messages, videos, revision: Number(readMeta('hub_revision') || 1) };
  }

  function writeHub({ tasks = [], messages = [], videos = [] }) {
    const stamp = nowIso();
    db.exec('BEGIN IMMEDIATE');
    try {
      const keepTasks = new Set();
      const upsertTask = db.prepare(
        `INSERT INTO tasks(id, name, owner, due, priority, done, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, owner = excluded.owner, due = excluded.due,
           priority = excluded.priority, done = excluded.done,
           position = excluded.position, updated_at = excluded.updated_at`,
      );
      tasks.forEach((task, index) => {
        keepTasks.add(task.id);
        upsertTask.run(
          task.id,
          task.name,
          task.owner || 'Unassigned',
          task.due || '',
          task.priority || 'Medium',
          task.done ? 1 : 0,
          index,
          task.createdAt || stamp,
          stamp,
        );
      });
      const dropTask = db.prepare('DELETE FROM tasks WHERE id = ?');
      for (const row of db.prepare('SELECT id FROM tasks').all()) {
        if (!keepTasks.has(row.id)) dropTask.run(row.id);
      }

      const keepMessages = new Set();
      const upsertMessage = db.prepare(
        `INSERT INTO messages(id, author, body, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           author = excluded.author, body = excluded.body, updated_at = excluded.updated_at`,
      );
      messages.forEach((message) => {
        keepMessages.add(message.id);
        upsertMessage.run(
          message.id,
          message.author || 'Guest',
          message.body,
          message.createdAt || stamp,
          stamp,
        );
      });
      const dropMessage = db.prepare('DELETE FROM messages WHERE id = ?');
      for (const row of db.prepare('SELECT id FROM messages').all()) {
        if (!keepMessages.has(row.id)) dropMessage.run(row.id);
      }

      const keepVideos = new Set();
      const upsertVideo = db.prepare(
        `INSERT INTO videos(id, url, provider, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET url = excluded.url, provider = excluded.provider,
           updated_at = excluded.updated_at`,
      );
      videos.forEach((video) => {
        keepVideos.add(video.id);
        upsertVideo.run(video.id, video.url, providerOf(video.url), video.createdAt || stamp, stamp);
      });
      const dropVideo = db.prepare('DELETE FROM videos WHERE id = ?');
      for (const row of db.prepare('SELECT id FROM videos').all()) {
        if (!keepVideos.has(row.id)) dropVideo.run(row.id);
      }

      bump('hub_revision');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    prune();
    return readHub();
  }

  /* ---------------------------------------------------------------------- */
  /* Safety profile and review log                                          */
  /* ---------------------------------------------------------------------- */

  function readSafety() {
    const row = db.prepare(`SELECT * FROM safety_state WHERE id = 'shared'`).get();
    const events = db
      .prepare('SELECT * FROM safety_events ORDER BY created_at DESC, rowid DESC LIMIT ?')
      .all(EVENT_KEEP)
      .map(eventRow);
    return {
      state: row
        ? {
            ageBand: row.age_band,
            strikes: Number(row.strikes),
            blockedUntil: row.blocked_until === null ? null : Number(row.blocked_until),
            removed: asBool(row.removed),
          }
        : { ageBand: 'teen', strikes: 0, blockedUntil: null, removed: false },
      events,
      revision: Number(readMeta('safety_revision') || 1),
    };
  }

  function writeSafety(state = {}) {
    const band = ['kid', 'teen', 'adult'].includes(state.ageBand) ? state.ageBand : 'teen';
    const strikes = Number.isFinite(Number(state.strikes))
      ? Math.min(Math.max(Math.floor(Number(state.strikes)), 0), 99)
      : 0;
    const blocked = Number(state.blockedUntil);
    db.prepare(
      `INSERT INTO safety_state(id, age_band, strikes, blocked_until, removed, updated_at)
       VALUES ('shared', ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         age_band = excluded.age_band, strikes = excluded.strikes,
         blocked_until = excluded.blocked_until, removed = excluded.removed,
         updated_at = excluded.updated_at`,
    ).run(
      band,
      strikes,
      Number.isFinite(blocked) && blocked > 0 ? Math.floor(blocked) : null,
      state.removed ? 1 : 0,
      nowIso(),
    );
    bump('safety_revision');
    return readSafety();
  }

  function addSafetyEvent({ reason = 'inappropriate content', surface = 'chat' } = {}) {
    db.prepare(
      `INSERT INTO safety_events(id, reason, surface, created_at) VALUES (?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      String(reason).slice(0, 120) || 'inappropriate content',
      String(surface).slice(0, 32) || 'chat',
      nowIso(),
    );
    bump('safety_revision');
    prune();
    return readSafety();
  }

  /* ---------------------------------------------------------------------- */
  /* Reads the panels can use                                               */
  /* ---------------------------------------------------------------------- */

  function stats() {
    const counts = db.prepare('SELECT * FROM task_stats').get() || {};
    const last = db
      .prepare('SELECT kind, detail, created_at AS createdAt FROM activity_log ORDER BY id DESC LIMIT 1')
      .get();
    return {
      ...counts,
      revision: Number(readMeta('hub_revision') || 1),
      lastActivity: last || null,
      engine: 'sqlite',
      fullTextSearch: fts,
    };
  }

  function searchMessages(query, limit = 20) {
    const text = String(query || '').trim().slice(0, 120);
    if (!text) return [];
    const take = Math.min(Math.max(Number(limit) || 20, 1), 50);
    if (fts) {
      try {
        return db
          .prepare(
            `SELECT m.id, m.author, m.body, m.created_at AS createdAt
             FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
             WHERE messages_fts MATCH ? ORDER BY f.rank LIMIT ?`,
          )
          .all(ftsQuery(text), take)
          .map((row) => ({
            id: row.id,
            author: row.author,
            body: row.body,
            createdAt: row.createdAt,
          }));
      } catch {
        /* fall through to LIKE */
      }
    }
    return db
      .prepare(
        `SELECT id, author, body, created_at AS createdAt FROM messages
         WHERE body LIKE ? ORDER BY created_at DESC LIMIT ?`,
      )
      .all(`%${text}%`, take)
      .map((row) => ({ id: row.id, author: row.author, body: row.body, createdAt: row.createdAt }));
  }

  function activity(limit = 50) {
    return db
      .prepare('SELECT kind, detail, created_at AS createdAt FROM activity_log ORDER BY id DESC LIMIT ?')
      .all(Math.min(Math.max(Number(limit) || 50, 1), 200));
  }

  importLegacy();

  return {
    file,
    readHub,
    writeHub,
    readSafety,
    writeSafety,
    addSafetyEvent,
    stats,
    searchMessages,
    activity,
    close: () => db.close(),
  };
}
