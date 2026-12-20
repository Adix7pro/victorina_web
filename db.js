'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'victorina.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS questions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  text        TEXT    NOT NULL,
  video_path  TEXT,
  video_url   TEXT,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS options (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  text        TEXT    NOT NULL,
  is_correct  INTEGER NOT NULL DEFAULT 0,
  position    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_options_q ON options(question_id);

CREATE TABLE IF NOT EXISTS participants (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name   TEXT    NOT NULL,
  last_name    TEXT    NOT NULL,
  token        TEXT    NOT NULL UNIQUE,
  starred      INTEGER NOT NULL DEFAULT 0,
  completed_at TEXT,
  won_at       TEXT,
  created_at   TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS answers (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id    INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  option_ids     TEXT    NOT NULL,
  answered_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE(participant_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_answers_q ON answers(question_id);

CREATE TABLE IF NOT EXISTS question_videos (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  video_path  TEXT,
  video_url   TEXT,
  position    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_qvideos_q ON question_videos(question_id);

CREATE TABLE IF NOT EXISTS qr_codes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  url        TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// --- Migratsiya: variantlarga video ustuni ---
const optionCols = db.prepare('PRAGMA table_info(options)').all().map((c) => c.name);
if (!optionCols.includes('video_path')) db.exec('ALTER TABLE options ADD COLUMN video_path TEXT');
if (!optionCols.includes('video_name')) db.exec('ALTER TABLE options ADD COLUMN video_name TEXT');
const qvCols = db.prepare('PRAGMA table_info(question_videos)').all().map((c) => c.name);
if (!qvCols.includes('video_name')) db.exec('ALTER TABLE question_videos ADD COLUMN video_name TEXT');

// --- Migratsiya: eski "bitta video" maydonlarini question_videos jadvaliga ko'chirish ---
db.transaction(() => {
  const legacy = db
    .prepare('SELECT id, video_path, video_url FROM questions WHERE video_path IS NOT NULL OR video_url IS NOT NULL')
    .all();
  const ins = db.prepare('INSERT INTO question_videos (question_id, video_path, video_url, position) VALUES (?, ?, ?, 0)');
  for (const q of legacy) ins.run(q.id, q.video_path, q.video_path ? null : q.video_url);
  if (legacy.length) db.prepare('UPDATE questions SET video_path = NULL, video_url = NULL').run();
})();

module.exports = db;
