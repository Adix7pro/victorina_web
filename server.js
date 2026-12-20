'use strict';
require('dotenv').config();

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { Server } = require('socket.io');
const QRCode = require('qrcode');
const db = require('./db');

// ---------- Sozlamalar ----------
const PORT = Number(process.env.PORT) || 3000;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const MAX_VIDEO_MB = Number(process.env.MAX_VIDEO_MB) || 500;
const TEAM_NAME = process.env.TEAM_NAME || 'Uyda';
const SESSION_HOURS = 24;
const COOKIE_NAME = 'vadm';

if (!ADMIN_PASSWORD || !SESSION_SECRET || SESSION_SECRET.length < 16) {
  console.error('\n[XATO] .env faylida ADMIN_PASSWORD va SESSION_SECRET (kamida 16 belgi) bo\'lishi shart.');
  console.error('       .env.example faylidan nusxa oling: cp .env.example .env\n');
  process.exit(1);
}

const UPLOAD_DIR = path.join(__dirname, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
const server = http.createServer(app);
const io = new Server(server);
const adminIo = io.of('/admin');

app.use(express.json({ limit: '1mb' }));

// ---------- Yordamchi funksiyalar ----------
function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('hex');
}
function makeSession() {
  const exp = String(Date.now() + SESSION_HOURS * 3600 * 1000);
  return exp + '.' + sign(exp);
}
function verifySession(token) {
  if (!token || typeof token !== 'string') return false;
  const [exp, mac] = token.split('.');
  if (!exp || !mac) return false;
  const expected = sign(exp);
  if (mac.length !== expected.length) return false;
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return false;
  return Number(exp) > Date.now();
}
function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((part) => {
    const i = part.indexOf('=');
    if (i > -1) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function cleanName(s) {
  return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
}
function notifyAdmins(type, payload) {
  adminIo.emit('changed', { type, ...(payload || {}) });
}
function removeUpload(file) {
  if (!file) return;
  const p = path.join(UPLOAD_DIR, path.basename(file));
  fs.unlink(p, () => {});
}

// ---------- Ma'lumotlarni o'qish ----------
const stmt = {
  questions: db.prepare("SELECT * FROM questions ORDER BY (kind = 'main') DESC, position, id"),
  question: db.prepare('SELECT * FROM questions WHERE id = ?'),
  mainQuestion: db.prepare("SELECT * FROM questions WHERE kind = 'main' LIMIT 1"),
  options: db.prepare('SELECT * FROM options ORDER BY question_id, position, id'),
  videosAll: db.prepare('SELECT * FROM question_videos ORDER BY question_id, position, id'),
  optionsOf: db.prepare('SELECT * FROM options WHERE question_id = ? ORDER BY position, id'),
  categories: db.prepare('SELECT * FROM categories ORDER BY position, id'),
  participants: db.prepare('SELECT * FROM participants ORDER BY id DESC'),
  participant: db.prepare('SELECT * FROM participants WHERE id = ?'),
  byToken: db.prepare('SELECT * FROM participants WHERE token = ?'),
  answers: db.prepare('SELECT * FROM answers'),
  answersOf: db.prepare('SELECT * FROM answers WHERE participant_id = ?'),
  countQuestions: db.prepare('SELECT COUNT(*) AS n FROM questions'),
  countAnswersOf: db.prepare('SELECT COUNT(*) AS n FROM answers WHERE participant_id = ?'),
};

// Toifa ranglari (tartib bo'yicha)
const CAT_COLORS = ['#ff5000', '#2563eb', '#16a34a', '#9333ea', '#f59e0b', '#0891b2', '#db2777', '#65a30d'];
function loadCategories() {
  return stmt.categories.all().map((c, i) => ({
    id: c.id,
    name: c.name,
    result_text: c.result_text,
    goal_text: c.goal_text || '',
    color: CAT_COLORS[i % CAT_COLORS.length],
  }));
}

// Asosiy savol variantlarini toifalar bilan moslashtirish
const syncMainQuestion = db.transaction(() => {
  const main = stmt.mainQuestion.get();
  if (!main) return;
  const cats = stmt.categories.all();
  const existing = stmt.optionsOf.all(main.id);
  const byCat = new Map(existing.filter((o) => o.category_id).map((o) => [o.category_id, o]));
  const keep = new Set();
  cats.forEach((c, i) => {
    const o = byCat.get(c.id);
    if (o) {
      db.prepare('UPDATE options SET text = ?, position = ?, is_correct = 0 WHERE id = ?').run(c.name, i, o.id);
      keep.add(o.id);
    } else {
      const id = db
        .prepare('INSERT INTO options (question_id, text, is_correct, position, category_id) VALUES (?, ?, 0, ?, ?)')
        .run(main.id, c.name, i, c.id).lastInsertRowid;
      keep.add(id);
    }
  });
  for (const o of existing) if (!keep.has(o.id)) db.prepare('DELETE FROM options WHERE id = ?').run(o.id);
});
syncMainQuestion();

function loadQuestions(forAdmin) {
  const qs = stmt.questions.all();
  const byQ = new Map(qs.map((q) => [q.id, { options: [], videos: [], correct: 0 }]));
  for (const o of stmt.options.all()) {
    const b = byQ.get(o.question_id);
    if (!b) continue;
    const item = { id: o.id, text: o.text, video: o.video_path ? '/uploads/' + o.video_path : null };
    if (forAdmin) {
      item.is_correct = !!o.is_correct;
      item.video_file = o.video_path || null;
      item.video_name = o.video_name || null;
      item.category_id = o.category_id || null;
    }
    if (o.is_correct) b.correct++;
    b.options.push(item);
  }
  for (const v of stmt.videosAll.all()) {
    const b = byQ.get(v.question_id);
    if (!b) continue;
    b.videos.push(
      v.video_path
        ? { id: v.id, type: 'file', src: '/uploads/' + v.video_path, file: v.video_path, name: v.video_name || null }
        : { id: v.id, type: 'url', src: v.video_url, name: v.video_name || null }
    );
  }
  return qs.map((q, i) => {
    const b = byQ.get(q.id);
    return {
      id: q.id,
      number: i + 1,
      kind: q.kind === 'main' ? 'main' : 'normal',
      text: q.text,
      videos: b.videos,
      multiple: b.correct > 1,
      options: b.options,
    };
  });
}

function parseIds(json) {
  try {
    const a = JSON.parse(json);
    return Array.isArray(a) ? a.map(Number) : [];
  } catch {
    return [];
  }
}

function correctMap() {
  const map = new Map();
  for (const o of stmt.options.all()) {
    if (!map.has(o.question_id)) map.set(o.question_id, new Set());
    if (o.is_correct) map.get(o.question_id).add(o.id);
  }
  return map;
}
function isCorrect(ids, set) {
  if (!set || set.size === 0) return false;
  if (ids.length !== set.size) return false;
  return ids.every((id) => set.has(id));
}

// ---------- Natija (toifa) hisobi ----------
// Har bir tanlangan variantning toifasi sanaladi; eng ko'p to'plagan toifa — natija.
// Teng bo'lsa: asosiy savolda tanlangan toifa, u ham bo'lmasa — toifalar tartibidagi birinchisi.
function resultContext() {
  const cats = loadCategories();
  const optCat = new Map();
  for (const o of stmt.options.all()) if (o.category_id) optCat.set(o.id, o.category_id);
  const main = stmt.mainQuestion.get();
  return { cats, optCat, mainId: main ? main.id : null };
}
function computeResult(answerList, ctx) {
  if (!ctx.cats.length) return null;
  // Asosiy savol — xodim o'zini qanday ko'radi; qolgan savollar — javoblari qaysi toifaga mos
  const counts = new Map(ctx.cats.map((c) => [c.id, 0]));
  let mainCat = null;
  for (const a of answerList) {
    for (const id of parseIds(a.option_ids)) {
      const c = ctx.optCat.get(id);
      if (!c || !counts.has(c)) continue;
      if (a.question_id === ctx.mainId) mainCat = c;
      else counts.set(c, counts.get(c) + 1);
    }
  }
  const self = ctx.cats.find((c) => c.id === mainCat) || null;
  const total = [...counts.values()].reduce((n, x) => n + x, 0);
  if (!total && !self) return null;
  const max = Math.max(...counts.values());
  const tied = total ? ctx.cats.filter((c) => counts.get(c.id) === max) : [self];
  const win = (self && tied.find((c) => c.id === self.id)) || tied[0];
  const pct = (id) => (total ? Math.round((counts.get(id) / total) * 100) : 0);
  const match = !!self && self.id === win.id;

  // --- Shaxsiy xulosa ---
  const q = (c) => '«' + c.name + '»';
  const parts = [];
  const list = (arr) => (arr.length > 1 ? arr.slice(0, -1).map(q).join(', ') + ' va ' + q(arr[arr.length - 1]) : q(arr[0]));
  const isTie = total > 0 && tied.length > 1;
  if (isTie) {
    parts.push(
      (self ? `Siz o'zingizni kelajakda ${q(self)} sifatida ko'rasiz. ` : '') +
        `Javoblaringizda ${list(tied)} fazilatlari teng darajada namoyon bo'ldi — siz ko'p qirrali xodimsiz!` +
        (self && !match ? ` Hozircha ${q(self)} ga mos javoblar — ${pct(self.id)}%.` : '')
    );
  } else if (!self) {
    parts.push(`Javoblaringiz ko'proq ${q(win)} toifasiga mos keladi.`);
  } else if (!total) {
    parts.push(`Siz o'zingizni kelajakda ${q(self)} sifatida ko'rasiz.`);
  } else if (match && pct(win.id) >= 60) {
    parts.push(
      `Siz o'zingizni kelajakda ${q(self)} sifatida ko'rasiz — javoblaringiz ham aynan shuni tasdiqlaydi! 🎯 ` +
        `Tanlovlaringizning ${pct(win.id)}% i shu toifaga mos.`
    );
  } else if (match) {
    parts.push(
      `Siz o'zingizni kelajakda ${q(self)} sifatida ko'rasiz va javoblaringiz ham ko'proq shunga mos (${pct(win.id)}%). ` +
        `Lekin boshqa toifalar fazilatlari ham sizda yaqqol ko'rinadi.`
    );
  } else {
    parts.push(
      `Siz o'zingizni kelajakda ${q(self)} sifatida ko'rasiz, ammo javoblaringiz hozircha ko'proq ${q(win)} ga mos keladi ` +
        `(${pct(win.id)}%). ${q(self)} ga mos javoblar — ${pct(self.id)}%.`
    );
  }
  if (win.result_text) parts.push(win.result_text);
  if (self && !match && self.goal_text) parts.push(`${self.name} bo'lish uchun: ${self.goal_text}`);

  return {
    category: { id: win.id, name: win.name, result_text: win.result_text, color: win.color },
    self: self ? { id: self.id, name: self.name, color: self.color } : null,
    match,
    text: parts.join('\n\n'),
    counts: ctx.cats.map((c) => ({ id: c.id, name: c.name, color: c.color, count: counts.get(c.id), pct: pct(c.id) })),
    total,
  };
}

function participantSummary(p, totalQuestions, answersByP, cmap, ctx) {
  const list = answersByP.get(p.id) || [];
  let correct = 0;
  for (const a of list) if (isCorrect(parseIds(a.option_ids), cmap.get(a.question_id))) correct++;
  const r = computeResult(list, ctx);
  return {
    id: p.id,
    first_name: p.first_name,
    last_name: p.last_name,
    full_name: p.first_name + ' ' + p.last_name,
    starred: !!p.starred,
    completed: !!p.completed_at,
    completed_at: p.completed_at,
    won_at: p.won_at,
    created_at: p.created_at,
    answered: list.length,
    correct,
    total: totalQuestions,
    result: r ? { name: r.category.name, color: r.category.color } : null,
    self: r && r.self ? r.self.name : null,
  };
}

function answersGrouped() {
  const answersByP = new Map();
  for (const a of stmt.answers.all()) {
    if (!answersByP.has(a.participant_id)) answersByP.set(a.participant_id, []);
    answersByP.get(a.participant_id).push(a);
  }
  return answersByP;
}

function allParticipants() {
  const total = stmt.countQuestions.get().n;
  const cmap = correctMap();
  const ctx = resultContext();
  const answersByP = answersGrouped();
  return stmt.participants.all().map((p) => participantSummary(p, total, answersByP, cmap, ctx));
}

function buildStats() {
  const questions = loadQuestions(true);
  const participants = stmt.participants.all();
  const names = new Map(participants.map((p) => [p.id, p.first_name + ' ' + p.last_name]));
  const answers = stmt.answers.all();
  const cmap = correctMap();
  const ctx = resultContext();
  const catById = new Map(ctx.cats.map((c) => [c.id, c]));

  const byQ = new Map(questions.map((q) => [q.id, []]));
  for (const a of answers) if (byQ.has(a.question_id)) byQ.get(a.question_id).push(a);

  const qStats = questions.map((q) => {
    const list = byQ.get(q.id) || [];
    const counts = new Map(q.options.map((o) => [o.id, []]));
    let correct = 0;
    for (const a of list) {
      const ids = parseIds(a.option_ids);
      if (isCorrect(ids, cmap.get(q.id))) correct++;
      for (const id of ids) if (counts.has(id)) counts.get(id).push(names.get(a.participant_id) || '?');
    }
    const hasCorrect = q.options.some((o) => o.is_correct);
    return {
      id: q.id,
      number: q.number,
      kind: q.kind,
      text: q.text,
      multiple: q.multiple,
      has_correct: hasCorrect,
      answered: list.length,
      correct,
      options: q.options.map((o) => {
        const c = o.category_id ? catById.get(o.category_id) : null;
        return {
          id: o.id,
          text: o.text,
          is_correct: o.is_correct,
          category: c ? { id: c.id, name: c.name, color: c.color } : null,
          count: counts.get(o.id).length,
          people: counts.get(o.id),
        };
      }),
    };
  });

  // Yakunlaganlarning natija toifalari bo'yicha taqsimoti
  const answersByP = answersGrouped();
  const resCount = new Map(ctx.cats.map((c) => [c.id, []]));
  const selfMatch = { match: 0, total: 0 };
  for (const p of participants) {
    if (!p.completed_at) continue;
    const r = computeResult(answersByP.get(p.id) || [], ctx);
    if (r && resCount.has(r.category.id)) resCount.get(r.category.id).push(p.first_name + ' ' + p.last_name);
    if (r && r.self) {
      selfMatch.total++;
      if (r.match) selfMatch.match++;
    }
  }
  const results = ctx.cats.map((c) => ({
    id: c.id,
    name: c.name,
    color: c.color,
    count: resCount.get(c.id).length,
    people: resCount.get(c.id),
  }));

  const qNumber = new Map(questions.map((q) => [q.id, q.number]));
  const optText = new Map();
  questions.forEach((q) => q.options.forEach((o) => optText.set(o.id, o.text)));
  const recent = answers
    .slice()
    .sort((a, b) => (a.answered_at < b.answered_at ? 1 : a.answered_at > b.answered_at ? -1 : b.id - a.id))
    .slice(0, 25)
    .map((a) => {
      const ids = parseIds(a.option_ids);
      const set = cmap.get(a.question_id);
      return {
        name: names.get(a.participant_id) || '?',
        question: qNumber.get(a.question_id),
        answer: ids.map((id) => optText.get(id)).filter(Boolean).join(', '),
        correct: set && set.size ? isCorrect(ids, set) : null,
        at: a.answered_at,
      };
    });

  return {
    totals: {
      participants: participants.length,
      completed: participants.filter((p) => p.completed_at).length,
      starred: participants.filter((p) => p.starred).length,
      questions: questions.length,
      answers: answers.length,
    },
    questions: qStats,
    results,
    self_match: selfMatch,
    recent,
  };
}
// ---------- Video yuklash ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      const ext = (path.extname(file.originalname) || '.mp4').toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, Date.now() + '-' + crypto.randomBytes(6).toString('hex') + ext);
    },
  }),
  limits: { fileSize: MAX_VIDEO_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^video\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('Faqat video fayl yuklash mumkin'));
  },
});

// ---------- Ishtirokchi API ----------
function participantAuth(req, res, next) {
  const token = req.get('x-token');
  const p = token ? stmt.byToken.get(token) : null;
  if (!p) return res.status(401).json({ error: 'Ishtirokchi topilmadi. Qaytadan ro\'yxatdan o\'ting.' });
  req.participant = p;
  next();
}

function progressOf(p) {
  const total = stmt.countQuestions.get().n;
  const answered = stmt.countAnswersOf.get(p.id).n;
  return {
    id: p.id,
    first_name: p.first_name,
    last_name: p.last_name,
    completed: !!p.completed_at,
    answered,
    total,
    result: p.completed_at ? resultOf(p.id) : null,
  };
}
function resultOf(pid) {
  const r = computeResult(stmt.answersOf.all(pid), resultContext());
  return r
    ? { name: r.category.name, text: r.text, color: r.category.color, counts: r.counts, self: r.self, match: r.match }
    : null;
}

app.get('/api/config', (req, res) => {
  res.json({ team: TEAM_NAME, questions: stmt.countQuestions.get().n });
});

app.post('/api/register', (req, res) => {
  const first = cleanName(req.body.first_name);
  const last = cleanName(req.body.last_name);
  if (first.length < 2 || last.length < 2) {
    return res.status(400).json({ error: 'Ism va familiyani to\'liq kiriting.' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  const info = db
    .prepare('INSERT INTO participants (first_name, last_name, token) VALUES (?, ?, ?)')
    .run(first, last, token);
  const p = stmt.participant.get(info.lastInsertRowid);
  notifyAdmins('participant');
  res.json({ token, participant: progressOf(p) });
});

app.get('/api/me', participantAuth, (req, res) => {
  res.json({ participant: progressOf(req.participant) });
});

app.get('/api/quiz', participantAuth, (req, res) => {
  const questions = loadQuestions(false);
  const answers = {};
  for (const a of stmt.answersOf.all(req.participant.id)) answers[a.question_id] = parseIds(a.option_ids);
  res.json({ participant: progressOf(req.participant), questions, answers });
});

function markCompletedIfDone(p) {
  const total = stmt.countQuestions.get().n;
  const answered = stmt.countAnswersOf.get(p.id).n;
  if (total > 0 && answered >= total && !p.completed_at) {
    db.prepare("UPDATE participants SET completed_at = datetime('now'), starred = 1 WHERE id = ?").run(p.id);
    return true;
  }
  return false;
}

app.post('/api/answer', participantAuth, (req, res) => {
  const p = req.participant;
  if (p.completed_at) return res.status(400).json({ error: 'Siz viktorinani yakunlagansiz.' });
  const qid = Number(req.body.question_id);
  const q = stmt.question.get(qid);
  if (!q) return res.status(404).json({ error: 'Savol topilmadi.' });

  const valid = new Set(stmt.optionsOf.all(qid).map((o) => o.id));
  const ids = [...new Set((Array.isArray(req.body.option_ids) ? req.body.option_ids : []).map(Number))].filter((id) =>
    valid.has(id)
  );
  if (ids.length === 0) return res.status(400).json({ error: 'Javobni tanlang.' });

  db.prepare(
    `INSERT INTO answers (participant_id, question_id, option_ids) VALUES (?, ?, ?)
     ON CONFLICT(participant_id, question_id) DO UPDATE SET option_ids = excluded.option_ids, answered_at = datetime('now')`
  ).run(p.id, qid, JSON.stringify(ids));

  const done = markCompletedIfDone(p);
  notifyAdmins('answer', { participant_id: p.id });
  res.json({ ok: true, participant: progressOf(stmt.participant.get(p.id)), completed: done });
});

app.post('/api/finish', participantAuth, (req, res) => {
  const p = req.participant;
  markCompletedIfDone(p);
  const fresh = stmt.participant.get(p.id);
  if (!fresh.completed_at) {
    return res.status(400).json({ error: 'Hali barcha savollarga javob berilmagan.', participant: progressOf(fresh) });
  }
  notifyAdmins('participant');
  res.json({ ok: true, participant: progressOf(fresh) });
});

// ---------- Admin autentifikatsiya ----------
const loginAttempts = new Map();
function adminAuth(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  if (!verifySession(cookies[COOKIE_NAME])) return res.status(401).json({ error: 'Kirish talab qilinadi' });
  next();
}

app.post('/api/admin/login', (req, res) => {
  const ip = req.ip;
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, until: 0 };
  if (rec.until > now) {
    return res.status(429).json({ error: 'Juda ko\'p urinish. Birozdan keyin qayta urinib ko\'ring.' });
  }
  const { username, password } = req.body || {};
  if (safeEqual(username || '', ADMIN_USERNAME) && safeEqual(password || '', ADMIN_PASSWORD)) {
    loginAttempts.delete(ip);
    const secure = req.secure ? '; Secure' : '';
    res.setHeader(
      'Set-Cookie',
      `${COOKIE_NAME}=${encodeURIComponent(makeSession())}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_HOURS * 3600}${secure}`
    );
    return res.json({ ok: true });
  }
  rec.count++;
  if (rec.count >= 5) {
    rec.until = now + 5 * 60 * 1000;
    rec.count = 0;
  }
  loginAttempts.set(ip, rec);
  res.status(401).json({ error: 'Login yoki parol noto\'g\'ri.' });
});

app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
  res.json({ ok: true });
});

app.get('/api/admin/me', adminAuth, (req, res) => res.json({ ok: true, username: ADMIN_USERNAME, team: TEAM_NAME }));

// ---------- Admin: savollar ----------
app.get('/api/admin/questions', adminAuth, (req, res) => {
  res.json({ questions: loadQuestions(true), max_video_mb: MAX_VIDEO_MB });
});

// --- Video fayllar ---
function validFile(name) {
  const f = path.basename(String(name || ''));
  return /^[\w.-]+$/.test(f) && fs.existsSync(path.join(UPLOAD_DIR, f)) ? f : null;
}

const refStmt = db.prepare(
  'SELECT 1 FROM question_videos WHERE video_path = ? UNION ALL SELECT 1 FROM options WHERE video_path = ? LIMIT 1'
);
function filesOfQuestion(qid) {
  return db
    .prepare(
      `SELECT video_path AS f FROM question_videos WHERE question_id = ? AND video_path IS NOT NULL
       UNION SELECT video_path FROM options WHERE question_id = ? AND video_path IS NOT NULL`
    )
    .all(qid, qid)
    .map((r) => r.f);
}
function removeUnreferenced(files) {
  for (const f of files) if (f && !refStmt.get(f, f)) removeUpload(f);
}

// Hech qayerga biriktirilmagan, 24 soatdan eski fayllarni tozalash
function sweepUploads() {
  try {
    const ref = new Set(
      db
        .prepare(
          `SELECT video_path AS f FROM question_videos WHERE video_path IS NOT NULL
           UNION SELECT video_path FROM options WHERE video_path IS NOT NULL`
        )
        .all()
        .map((r) => r.f)
    );
    for (const f of fs.readdirSync(UPLOAD_DIR)) {
      if (f.startsWith('.') || ref.has(f)) continue;
      const st = fs.statSync(path.join(UPLOAD_DIR, f));
      if (Date.now() - st.mtimeMs > 24 * 3600 * 1000) removeUpload(f);
    }
  } catch (e) {
    console.error('Uploads tozalashda xato:', e.message);
  }
}
sweepUploads();
setInterval(sweepUploads, 6 * 3600 * 1000).unref();

app.post('/api/admin/upload', adminAuth, (req, res) => {
  upload.single('video')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Video hajmi ${MAX_VIDEO_MB} MB dan oshmasligi kerak.` : err.message;
      return res.status(400).json({ error: msg });
    }
    if (!req.file) return res.status(400).json({ error: 'Video tanlanmagan.' });
    // multer asl nomni latin1 sifatida beradi — UTF-8 ga o'giramiz (kirill/o'zbek harflari uchun)
    let name = req.file.originalname || '';
    try { name = Buffer.from(name, 'latin1').toString('utf8'); } catch (e) { /* ignore */ }
    res.json({ file: req.file.filename, src: '/uploads/' + req.file.filename, name: name.slice(0, 200) });
  });
});

// --- Savolni tekshirish va saqlash ---
const catExists = db.prepare('SELECT 1 FROM categories WHERE id = ?');
function parseQuestionInput(body) {
  const text = String(body.text || '').trim().slice(0, 1000);
  if (!text) return { error: 'Savol matnini kiriting.' };

  const videos = [];
  for (const v of Array.isArray(body.videos) ? body.videos : []) {
    if (v && v.file) {
      const f = validFile(v.file);
      if (!f) return { error: 'Video fayl topilmadi. Uni qayta yuklang.' };
      videos.push({ file: f, url: null, name: v.name ? String(v.name).slice(0, 200) : null });
    } else if (v && v.url) {
      const u = String(v.url).trim().slice(0, 1000);
      if (!/^https?:\/\//i.test(u)) return { error: 'Video havolasi http:// yoki https:// bilan boshlanishi kerak.' };
      videos.push({ file: null, url: u, name: v.name ? String(v.name).slice(0, 200) : null });
    }
  }
  if (videos.length > 20) return { error: 'Bitta savolga ko\'pi bilan 20 ta video qo\'shish mumkin.' };

  const options = [];
  for (const o of Array.isArray(body.options) ? body.options : []) {
    const t = String((o && o.text) || '').trim().slice(0, 500);
    if (!t) continue;
    let video = null;
    if (o.video) {
      video = validFile(o.video);
      if (!video) return { error: 'Variant videosi topilmadi. Uni qayta yuklang.' };
    }
    const videoName = video && o.video_name ? String(o.video_name).slice(0, 200) : null;
    const cat = o.category_id && catExists.get(Number(o.category_id)) ? Number(o.category_id) : null;
    options.push({
      id: o.id ? Number(o.id) : null,
      text: t,
      is_correct: false,
      video,
      video_name: videoName,
      category_id: cat,
    });
  }
  if (options.length < 2) return { error: 'Kamida 2 ta variant kiriting.' };
  return { text, videos, options };
}

function saveOptions(questionId, list) {
  const existing = new Map(stmt.optionsOf.all(questionId).map((o) => [o.id, o]));
  const keep = new Set();
  const upd = db.prepare(
    'UPDATE options SET text = ?, is_correct = ?, position = ?, video_path = ?, video_name = ?, category_id = ? WHERE id = ?'
  );
  const ins = db.prepare(
    `INSERT INTO options (question_id, text, is_correct, position, video_path, video_name, category_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  list.forEach((o, i) => {
    if (o.id && existing.has(o.id)) {
      upd.run(o.text, o.is_correct ? 1 : 0, i, o.video, o.video_name, o.category_id, o.id);
      keep.add(o.id);
    } else {
      ins.run(questionId, o.text, o.is_correct ? 1 : 0, i, o.video, o.video_name, o.category_id);
    }
  });
  for (const id of existing.keys()) if (!keep.has(id)) db.prepare('DELETE FROM options WHERE id = ?').run(id);
}

const saveQuestion = db.transaction((qid, data) => {
  db.prepare('UPDATE questions SET text = ?, video_path = NULL, video_url = NULL WHERE id = ?').run(data.text, qid);
  db.prepare('DELETE FROM question_videos WHERE question_id = ?').run(qid);
  const ins = db.prepare(
    'INSERT INTO question_videos (question_id, video_path, video_url, video_name, position) VALUES (?, ?, ?, ?, ?)'
  );
  data.videos.forEach((v, i) => ins.run(qid, v.file, v.url, v.name, i));
  saveOptions(qid, data.options);
});

app.post('/api/admin/questions', adminAuth, (req, res) => {
  const data = parseQuestionInput(req.body || {});
  if (data.error) return res.status(400).json({ error: data.error });
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM questions').get().p;
  const id = db.prepare('INSERT INTO questions (text, position) VALUES (?, ?)').run(data.text, pos).lastInsertRowid;
  saveQuestion(id, data);
  notifyAdmins('questions');
  res.json({ ok: true, id });
});

app.put('/api/admin/questions/:id', adminAuth, (req, res) => {
  const q = stmt.question.get(Number(req.params.id));
  if (!q) return res.status(404).json({ error: 'Savol topilmadi.' });
  if (q.kind === 'main') {
    const text = String((req.body && req.body.text) || '').trim().slice(0, 1000);
    if (!text) return res.status(400).json({ error: 'Savol matnini kiriting.' });
    const data = parseQuestionInput({ ...req.body, options: [{ text: 'a' }, { text: 'b' }] });
    if (data.error) return res.status(400).json({ error: data.error });
    const before = filesOfQuestion(q.id);
    db.transaction(() => {
      db.prepare('UPDATE questions SET text = ? WHERE id = ?').run(text, q.id);
      db.prepare('DELETE FROM question_videos WHERE question_id = ?').run(q.id);
      const ins = db.prepare(
        'INSERT INTO question_videos (question_id, video_path, video_url, video_name, position) VALUES (?, ?, ?, ?, ?)'
      );
      data.videos.forEach((v, i) => ins.run(q.id, v.file, v.url, v.name, i));
    })();
    removeUnreferenced(before);
    notifyAdmins('questions');
    return res.json({ ok: true });
  }
  const data = parseQuestionInput(req.body || {});
  if (data.error) return res.status(400).json({ error: data.error });
  const before = filesOfQuestion(q.id);
  saveQuestion(q.id, data);
  removeUnreferenced(before);
  notifyAdmins('questions');
  res.json({ ok: true });
});

app.delete('/api/admin/questions/:id', adminAuth, (req, res) => {
  const q = stmt.question.get(Number(req.params.id));
  if (!q) return res.status(404).json({ error: 'Savol topilmadi.' });
  if (q.kind === 'main') return res.status(400).json({ error: 'Asosiy savolni o\'chirib bo\'lmaydi.' });
  const before = filesOfQuestion(q.id);
  db.prepare('DELETE FROM questions WHERE id = ?').run(q.id);
  removeUnreferenced(before);
  notifyAdmins('questions');
  res.json({ ok: true });
});

app.post('/api/admin/questions/reorder', adminAuth, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
  const upd = db.prepare('UPDATE questions SET position = ? WHERE id = ?');
  db.transaction(() => ids.forEach((id, i) => upd.run(i + 1, id)))();
  notifyAdmins('questions');
  res.json({ ok: true });
});

// ---------- Admin: ishtirokchilar ----------
app.get('/api/admin/participants', adminAuth, (req, res) => {
  res.json({ participants: allParticipants() });
});

app.get('/api/admin/participants/:id', adminAuth, (req, res) => {
  const p = stmt.participant.get(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Ishtirokchi topilmadi.' });
  const questions = loadQuestions(true);
  const answers = new Map(stmt.answersOf.all(p.id).map((a) => [a.question_id, a]));
  const cmap = correctMap();
  const detail = questions.map((q) => {
    const a = answers.get(q.id);
    const ids = a ? parseIds(a.option_ids) : [];
    return {
      id: q.id,
      number: q.number,
      text: q.text,
      answered: !!a,
      answered_at: a ? a.answered_at : null,
      correct: a ? isCorrect(ids, cmap.get(q.id)) : false,
      has_correct: q.options.some((o) => o.is_correct),
      options: q.options.map((o) => ({ ...o, chosen: ids.includes(o.id) })),
    };
  });
  const summary = allParticipants().find((x) => x.id === p.id);
  const r = computeResult(stmt.answersOf.all(p.id), resultContext());
  res.json({ participant: summary, questions: detail, result: r });
});

app.patch('/api/admin/participants/:id', adminAuth, (req, res) => {
  const p = stmt.participant.get(Number(req.params.id));
  if (!p) return res.status(404).json({ error: 'Ishtirokchi topilmadi.' });
  if (typeof req.body.starred === 'boolean') {
    db.prepare('UPDATE participants SET starred = ? WHERE id = ?').run(req.body.starred ? 1 : 0, p.id);
  }
  if (req.body.won === false) db.prepare('UPDATE participants SET won_at = NULL WHERE id = ?').run(p.id);
  notifyAdmins('participant');
  res.json({ ok: true });
});

app.delete('/api/admin/participants/:id', adminAuth, (req, res) => {
  db.prepare('DELETE FROM participants WHERE id = ?').run(Number(req.params.id));
  notifyAdmins('participant');
  res.json({ ok: true });
});

// ---------- Admin: toifalar ----------
app.get('/api/admin/categories', adminAuth, (req, res) => res.json({ categories: loadCategories() }));

function cleanCategory(body) {
  const name = String((body && body.name) || '').trim().slice(0, 80);
  const text = String((body && body.result_text) || '').trim().slice(0, 3000);
  const goal = String((body && body.goal_text) || '').trim().slice(0, 3000);
  if (!name) return { error: 'Toifa nomini kiriting.' };
  return { name, text, goal };
}
app.post('/api/admin/categories', adminAuth, (req, res) => {
  const c = cleanCategory(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM categories').get().p;
  const id = db.prepare('INSERT INTO categories (name, result_text, goal_text, position) VALUES (?, ?, ?, ?)').run(c.name, c.text, c.goal, pos)
    .lastInsertRowid;
  syncMainQuestion();
  notifyAdmins('questions');
  res.json({ ok: true, id });
});
app.put('/api/admin/categories/:id', adminAuth, (req, res) => {
  const c = cleanCategory(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const r = db
    .prepare('UPDATE categories SET name = ?, result_text = ?, goal_text = ? WHERE id = ?')
    .run(c.name, c.text, c.goal, Number(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Toifa topilmadi.' });
  syncMainQuestion();
  notifyAdmins('questions');
  res.json({ ok: true });
});
app.delete('/api/admin/categories/:id', adminAuth, (req, res) => {
  if (db.prepare('SELECT COUNT(*) AS n FROM categories').get().n <= 1) {
    return res.status(400).json({ error: 'Kamida bitta toifa qolishi kerak.' });
  }
  db.prepare('DELETE FROM categories WHERE id = ?').run(Number(req.params.id));
  syncMainQuestion();
  notifyAdmins('questions');
  res.json({ ok: true });
});
app.post('/api/admin/categories/reorder', adminAuth, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids.map(Number) : [];
  const upd = db.prepare('UPDATE categories SET position = ? WHERE id = ?');
  db.transaction(() => ids.forEach((id, i) => upd.run(i + 1, id)))();
  syncMainQuestion();
  notifyAdmins('questions');
  res.json({ ok: true });
});

// ---------- Admin: tablo (katta ekran) ----------
function getDisplay() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'display'").get();
    const d = row ? JSON.parse(row.value) : null;
    if (d && ['overview', 'results', 'question', 'qr'].includes(d.mode)) return d;
  } catch { /* ignore */ }
  return { mode: 'overview', question_id: null };
}
app.get('/api/admin/display', adminAuth, (req, res) => {
  res.json({ display: getDisplay(), stats: buildStats(), team: TEAM_NAME, url: publicUrl(req) });
});
app.post('/api/admin/display', adminAuth, (req, res) => {
  const mode = String((req.body && req.body.mode) || '');
  if (!['overview', 'results', 'question', 'qr'].includes(mode)) return res.status(400).json({ error: 'Noto\'g\'ri rejim.' });
  const qid = mode === 'question' ? Number(req.body.question_id) : null;
  if (mode === 'question' && !stmt.question.get(qid)) return res.status(400).json({ error: 'Savol topilmadi.' });
  const value = JSON.stringify({ mode, question_id: qid });
  db.prepare("INSERT INTO settings (key, value) VALUES ('display', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
  notifyAdmins('display');
  res.json({ ok: true, display: getDisplay() });
});

// ---------- Admin: statistika ----------
app.get('/api/admin/stats', adminAuth, (req, res) => res.json(buildStats()));

// ---------- Admin: generatsiya ----------
app.get('/api/admin/draw', adminAuth, (req, res) => {
  const pool = db
    .prepare('SELECT id, first_name, last_name FROM participants WHERE starred = 1 AND won_at IS NULL ORDER BY id')
    .all();
  const winners = db
    .prepare('SELECT id, first_name, last_name, won_at FROM participants WHERE won_at IS NOT NULL ORDER BY won_at DESC, id DESC')
    .all();
  res.json({ pool, winners });
});

app.post('/api/admin/draw', adminAuth, (req, res) => {
  const pool = db.prepare('SELECT * FROM participants WHERE starred = 1 AND won_at IS NULL').all();
  if (pool.length === 0) return res.status(400).json({ error: 'Yulduzchali ishtirokchilar qolmadi.' });
  const winner = pool[crypto.randomInt(pool.length)];
  db.prepare("UPDATE participants SET won_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?").run(winner.id);
  notifyAdmins('draw');
  res.json({ winner: { id: winner.id, first_name: winner.first_name, last_name: winner.last_name } });
});

app.post('/api/admin/draw/reset', adminAuth, (req, res) => {
  db.prepare('UPDATE participants SET won_at = NULL').run();
  notifyAdmins('draw');
  res.json({ ok: true });
});

// ---------- Admin: QR kodlar ----------
function publicUrl(req) {
  const env = String(process.env.PUBLIC_URL || '').trim();
  if (env) return env.endsWith('/') ? env : env + '/';
  return `${req.protocol}://${req.get('host')}/`;
}

app.get('/api/admin/qr-codes', adminAuth, (req, res) => {
  res.json({
    main: { title: 'Viktorina sayti', url: publicUrl(req) },
    extra: db.prepare('SELECT * FROM qr_codes ORDER BY id DESC').all(),
  });
});

app.post('/api/admin/qr-codes', adminAuth, (req, res) => {
  const title = String((req.body && req.body.title) || '').trim().slice(0, 120);
  const url = String((req.body && req.body.url) || '').trim().slice(0, 1500);
  if (!url) return res.status(400).json({ error: 'Havola yoki matnni kiriting.' });
  const id = db.prepare('INSERT INTO qr_codes (title, url) VALUES (?, ?)').run(title || url, url).lastInsertRowid;
  res.json({ ok: true, id });
});

app.delete('/api/admin/qr-codes/:id', adminAuth, (req, res) => {
  db.prepare('DELETE FROM qr_codes WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
});

// QR rasm: /api/admin/qr?data=...&format=svg|png&size=1200&dl=nom
app.get('/api/admin/qr', adminAuth, async (req, res) => {
  const data = String(req.query.data || '').slice(0, 1500);
  if (!data) return res.status(400).json({ error: 'data kerak' });
  const opts = { errorCorrectionLevel: 'M', margin: 2, color: { dark: '#1b1b1f', light: '#ffffff' } };
  const dl = String(req.query.dl || '').replace(/[^\w.-]+/g, '_').slice(0, 60);
  try {
    if (req.query.format === 'png') {
      const size = Math.min(Math.max(Number(req.query.size) || 1200, 200), 4000);
      const buf = await QRCode.toBuffer(data, { ...opts, type: 'png', width: size });
      res.type('png');
      if (dl) res.setHeader('Content-Disposition', `attachment; filename="${dl}.png"`);
      return res.send(buf);
    }
    const svg = await QRCode.toString(data, { ...opts, type: 'svg' });
    res.type('image/svg+xml');
    if (dl) res.setHeader('Content-Disposition', `attachment; filename="${dl}.svg"`);
    res.send(svg);
  } catch (e) {
    res.status(400).json({ error: 'QR yaratib bo\'lmadi: matn juda uzun' });
  }
});

// ---------- Statik fayllar ----------
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', fallthrough: false }));
// HTML sahifalar: CSS/JS havolalariga versiya qo'shiladi (?v=...), shunda yangilanishdan keyin
// brauzer eski keshlangan faylni hech qachon ishlatmaydi.
const ASSET_VERSION = Date.now().toString(36);
function sendPage(file) {
  return (req, res) => {
    fs.readFile(path.join(__dirname, 'public', file), 'utf8', (err, html) => {
      if (err) return res.status(500).send('Server xatosi');
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(html.replace(/\{\{V\}\}/g, ASSET_VERSION));
    });
  };
}
app.get(['/admin', '/admin/', '/admin/index.html'], sendPage('admin/index.html'));
app.get(['/', '/index.html'], sendPage('index.html'));
app.get(['/tablo', '/tablo/'], sendPage('tablo.html'));
// CSS/JS har safar ETag orqali tekshiriladi
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, index: false }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Topilmadi' }));
app.use(sendPage('index.html'));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return;
  res.status(err.status || 500).json({ error: err.status === 404 ? 'Topilmadi' : 'Server xatosi' });
});

// ---------- Socket.IO (faqat admin) ----------
adminIo.use((socket, next) => {
  const cookies = parseCookies(socket.handshake.headers.cookie);
  if (verifySession(cookies[COOKIE_NAME])) return next();
  next(new Error('unauthorized'));
});

const HOST = process.env.HOST || '127.0.0.1';
server.listen(PORT, HOST, () => {
  console.log(`Viktorina ishga tushdi: http://${HOST}:${PORT}  (admin: /admin)`);
});
