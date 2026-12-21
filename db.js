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

CREATE TABLE IF NOT EXISTS categories (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  result_text TEXT    NOT NULL DEFAULT '',
  position    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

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
if (!optionCols.includes('category_id')) {
  db.exec('ALTER TABLE options ADD COLUMN category_id INTEGER REFERENCES categories(id) ON DELETE SET NULL');
}
const questionCols = db.prepare('PRAGMA table_info(questions)').all().map((c) => c.name);
if (!questionCols.includes('kind')) db.exec("ALTER TABLE questions ADD COLUMN kind TEXT NOT NULL DEFAULT 'normal'");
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

// --- Kahoot uslubi: media turi va muqova, vaqt chegarasi, ball ---
const addCol = (table, col, def) => {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
};
addCol('question_videos', 'kind', "TEXT NOT NULL DEFAULT 'video'"); // video | image
addCol('question_videos', 'cover_path', 'TEXT'); // video uchun muqova rasmi (ixtiyoriy)
addCol('questions', 'time_limit', 'INTEGER NOT NULL DEFAULT 20'); // soniya
addCol('answers', 'time_ms', 'INTEGER'); // javob berishga ketgan vaqt
addCol('answers', 'time_points', 'REAL NOT NULL DEFAULT 0'); // tezlik uchun ball
addCol('answers', 'timed_out', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS question_starts (
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id    INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  started_ms     INTEGER NOT NULL,
  PRIMARY KEY (participant_id, question_id)
);`);

// Barcha viktorina savollariga standart vaqt — 2000 soniya (bir marta)
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'time_2000'").get()) {
  db.exec('UPDATE questions SET time_limit = 2000');
  db.prepare("INSERT INTO settings (key, value) VALUES ('time_2000', '1')").run();
}

// --- Sovg'ali o'yin: to'g'ri javobli alohida savollar (viktorinadan oldin) ---
db.exec(`
CREATE TABLE IF NOT EXISTS prize_questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS prize_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_id INTEGER NOT NULL REFERENCES prize_questions(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  is_correct INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS prize_answers (
  participant_id INTEGER NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id    INTEGER NOT NULL REFERENCES prize_questions(id) ON DELETE CASCADE,
  option_id      INTEGER REFERENCES prize_options(id) ON DELETE SET NULL,
  is_correct     INTEGER NOT NULL DEFAULT 0,
  answered_ms    INTEGER NOT NULL,
  PRIMARY KEY (participant_id, question_id)
);`);
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'seeded_prize'").get()) {
  db.transaction(() => {
    const qid = db.prepare('INSERT INTO prize_questions (text, position) VALUES (?, 1)').run(
      'Ўзбекистон Республикаси Давлат герби қачон қабул қилинган?'
    ).lastInsertRowid;
    const ins = db.prepare('INSERT INTO prize_options (question_id, text, is_correct, position) VALUES (?, ?, ?, ?)');
    ins.run(qid, '1992 йил 2 июль куни қабул қилинган', 1, 0);
    ins.run(qid, '1991-yil 18-noyabrda', 0, 1);
    ins.run(qid, '1992 йил 10 декабрда', 0, 2);
    db.prepare("INSERT INTO settings (key, value) VALUES ('seeded_prize', '1')").run();
  })();
}

// To'g'ri/xato javob tushunchasi yo'q — barcha variantlar teng
db.exec('UPDATE options SET is_correct = 0 WHERE is_correct <> 0');
const catCols = db.prepare('PRAGMA table_info(categories)').all().map((c) => c.name);
if (!catCols.includes('goal_text')) db.exec("ALTER TABLE categories ADD COLUMN goal_text TEXT NOT NULL DEFAULT ''");
if (!catCols.includes('points')) {
  db.exec('ALTER TABLE categories ADD COLUMN points REAL NOT NULL DEFAULT 1');
  // Xodim — 1, Lider — 2, Rahbar — 3 (tartib bo'yicha)
  db.prepare('SELECT id FROM categories ORDER BY position, id').all()
    .forEach((c, i) => db.prepare('UPDATE categories SET points = ? WHERE id = ?').run(i + 1, c.id));
}

// --- Boshlang'ich toifalar va asosiy savol (faqat bir marta) ---
db.transaction(() => {
  const seeded = db.prepare("SELECT value FROM settings WHERE key = 'seeded_categories'").get();
  if (!seeded) {
    if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n === 0) {
      const ins = db.prepare('INSERT INTO categories (name, result_text, position, points) VALUES (?, ?, ?, ?)');
      ins.run(
        'Xodim',
        "Siz ishonchli va mas'uliyatli xodimsiz. Topshiriqlarni sifatli bajarasiz va jamoaning mustahkam tayanchisiz. Kelajakda yangi tajribalar sizni yanada yuqoriga olib chiqadi!",
        1,
        1
      );
      ins.run(
        'Lider',
        "Sizda yetakchilik qobiliyati bor! Atrofingizdagilarni ilhomlantirasiz va jamoani bir maqsad sari birlashtira olasiz. Bu fazilatingizni rivojlantirishda davom eting!",
        2,
        2
      );
      ins.run(
        'Rahbar',
        "Siz rahbar sifatida fikrlaysiz: mas'uliyatni o'z zimmangizga olasiz, qaror qabul qilasiz va natija uchun javob berasiz. Katta maqsadlar sizni kutmoqda!",
        3,
        3
      );
    }
    db.prepare("INSERT INTO settings (key, value) VALUES ('seeded_categories', '1')").run();
  }
  if (!db.prepare("SELECT value FROM settings WHERE key = 'seeded_goals'").get()) {
    const goals = {
      'Xodim':
        "O'z ishingizni mukammal bilish, intizom va mas'uliyat — ishonchli mutaxassisning asosi. Har bir topshiriqni sifatli bajarishga e'tibor bering.",
      Lider:
        "Liderlik — jamoaga yo'l ko'rsatish, tashabbus ko'rsatish va boshqalarni ilhomlantirish. Kichik loyihalarda tashabbusni o'z qo'lingizga olishdan boshlang.",
      Rahbar:
        "Rahbar bo'lish uchun qaror qabul qilish, mas'uliyatni o'z zimmangizga olish va natija uchun javob berishni mashq qiling. Rejalashtirish va odamlarni boshqarishni o'rganing.",
    };
    const upd = db.prepare("UPDATE categories SET goal_text = ? WHERE name = ? AND goal_text = ''");
    for (const [name, text] of Object.entries(goals)) upd.run(text, name);
    db.prepare("INSERT INTO settings (key, value) VALUES ('seeded_goals', '1')").run();
  }
  // Toifa nomlari: "Xodim", "Lider", "Rahbar" (bir marta, mavjud bazada ham — tartib bo'yicha)
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'renamed_cats_v1'").get()) {
    const names = ['Xodim', 'Lider', 'Rahbar'];
    const cats = db.prepare('SELECT id FROM categories ORDER BY position, id').all();
    const upd = db.prepare('UPDATE categories SET name = ? WHERE id = ?');
    cats.slice(0, 3).forEach((c, i) => upd.run(names[i], c.id));
    db.prepare("INSERT INTO settings (key, value) VALUES ('renamed_cats_v1', '1')").run();
  }
  if (!db.prepare("SELECT id FROM questions WHERE kind = 'main'").get()) {
    db.prepare("INSERT INTO questions (text, position, kind, time_limit) VALUES (?, 0, 'main', 2000)").run(
      "Kelajakdagi 10 yilda o'zingizni qanday xodim sifatida ko'rasiz?"
    );
  }
})();

module.exports = db;
