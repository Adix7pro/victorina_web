'use strict';
require('dotenv').config();

const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { Server } = require('socket.io');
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
  questions: db.prepare('SELECT * FROM questions ORDER BY position, id'),
  question: db.prepare('SELECT * FROM questions WHERE id = ?'),
  options: db.prepare('SELECT * FROM options ORDER BY question_id, position, id'),
  optionsOf: db.prepare('SELECT * FROM options WHERE question_id = ? ORDER BY position, id'),
  participants: db.prepare('SELECT * FROM participants ORDER BY id DESC'),
  participant: db.prepare('SELECT * FROM participants WHERE id = ?'),
  byToken: db.prepare('SELECT * FROM participants WHERE token = ?'),
  answers: db.prepare('SELECT * FROM answers'),
  answersOf: db.prepare('SELECT * FROM answers WHERE participant_id = ?'),
  countQuestions: db.prepare('SELECT COUNT(*) AS n FROM questions'),
  countAnswersOf: db.prepare('SELECT COUNT(*) AS n FROM answers WHERE participant_id = ?'),
};

function loadQuestions(withCorrect) {
  const qs = stmt.questions.all();
  const opts = stmt.options.all();
  const byQ = new Map(qs.map((q) => [q.id, []]));
  for (const o of opts) {
    const list = byQ.get(o.question_id);
    if (!list) continue;
    const item = { id: o.id, text: o.text };
    if (withCorrect) item.is_correct = !!o.is_correct;
    list.push(item);
  }
  return qs.map((q, i) => {
    const options = byQ.get(q.id) || [];
    const correctCount = opts.filter((o) => o.question_id === q.id && o.is_correct).length;
    return {
      id: q.id,
      number: i + 1,
      text: q.text,
      video: q.video_path ? '/uploads/' + q.video_path : null,
      video_url: q.video_url || null,
      multiple: correctCount > 1,
      options,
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

function participantSummary(p, totalQuestions, answersByP, cmap) {
  const list = answersByP.get(p.id) || [];
  let correct = 0;
  for (const a of list) if (isCorrect(parseIds(a.option_ids), cmap.get(a.question_id))) correct++;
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
  };
}

function allParticipants() {
  const total = stmt.countQuestions.get().n;
  const cmap = correctMap();
  const answersByP = new Map();
  for (const a of stmt.answers.all()) {
    if (!answersByP.has(a.participant_id)) answersByP.set(a.participant_id, []);
    answersByP.get(a.participant_id).push(a);
  }
  return stmt.participants.all().map((p) => participantSummary(p, total, answersByP, cmap));
}

function buildStats() {
  const questions = loadQuestions(true);
  const participants = stmt.participants.all();
  const names = new Map(participants.map((p) => [p.id, p.first_name + ' ' + p.last_name]));
  const answers = stmt.answers.all();
  const cmap = correctMap();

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
    return {
      id: q.id,
      number: q.number,
      text: q.text,
      multiple: q.multiple,
      answered: list.length,
      correct,
      options: q.options.map((o) => ({
        id: o.id,
        text: o.text,
        is_correct: o.is_correct,
        count: counts.get(o.id).length,
        people: counts.get(o.id),
      })),
    };
  });

  const qNumber = new Map(questions.map((q) => [q.id, q.number]));
  const optText = new Map();
  questions.forEach((q) => q.options.forEach((o) => optText.set(o.id, o.text)));
  const recent = answers
    .slice()
    .sort((a, b) => (a.answered_at < b.answered_at ? 1 : a.answered_at > b.answered_at ? -1 : b.id - a.id))
    .slice(0, 25)
    .map((a) => {
      const ids = parseIds(a.option_ids);
      return {
        name: names.get(a.participant_id) || '?',
        question: qNumber.get(a.question_id),
        answer: ids.map((id) => optText.get(id)).filter(Boolean).join(', '),
        correct: isCorrect(ids, cmap.get(a.question_id)),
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
  };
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

function parseOptionsInput(raw) {
  let list;
  try {
    list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return { error: 'Variantlar noto\'g\'ri formatda.' };
  }
  if (!Array.isArray(list)) return { error: 'Variantlar ro\'yxati kerak.' };
  list = list
    .map((o) => ({ id: o.id ? Number(o.id) : null, text: String(o.text || '').trim().slice(0, 500), is_correct: !!o.is_correct }))
    .filter((o) => o.text);
  if (list.length < 2) return { error: 'Kamida 2 ta variant kiriting.' };
  if (!list.some((o) => o.is_correct)) return { error: 'Kamida bitta to\'g\'ri javobni belgilang.' };
  return { list };
}

function handleUpload(req, res, next) {
  upload.single('video')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? `Video hajmi ${MAX_VIDEO_MB} MB dan oshmasligi kerak.` : err.message;
      return res.status(400).json({ error: msg });
    }
    next();
  });
}

const saveOptions = db.transaction((questionId, list) => {
  const existing = new Map(stmt.optionsOf.all(questionId).map((o) => [o.id, o]));
  const keep = new Set();
  list.forEach((o, i) => {
    if (o.id && existing.has(o.id)) {
      db.prepare('UPDATE options SET text = ?, is_correct = ?, position = ? WHERE id = ?').run(
        o.text,
        o.is_correct ? 1 : 0,
        i,
        o.id
      );
      keep.add(o.id);
    } else {
      db.prepare('INSERT INTO options (question_id, text, is_correct, position) VALUES (?, ?, ?, ?)').run(
        questionId,
        o.text,
        o.is_correct ? 1 : 0,
        i
      );
    }
  });
  for (const id of existing.keys()) if (!keep.has(id)) db.prepare('DELETE FROM options WHERE id = ?').run(id);
});

app.post('/api/admin/questions', adminAuth, handleUpload, (req, res) => {
  const text = String(req.body.text || '').trim();
  const videoUrl = String(req.body.video_url || '').trim() || null;
  const parsed = parseOptionsInput(req.body.options);
  if (!text || parsed.error) {
    if (req.file) removeUpload(req.file.filename);
    return res.status(400).json({ error: !text ? 'Savol matnini kiriting.' : parsed.error });
  }
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM questions').get().p;
  const info = db
    .prepare('INSERT INTO questions (text, video_path, video_url, position) VALUES (?, ?, ?, ?)')
    .run(text, req.file ? req.file.filename : null, req.file ? null : videoUrl, pos);
  saveOptions(info.lastInsertRowid, parsed.list.map((o) => ({ ...o, id: null })));
  notifyAdmins('questions');
  res.json({ ok: true, id: info.lastInsertRowid });
});

app.put('/api/admin/questions/:id', adminAuth, handleUpload, (req, res) => {
  const q = stmt.question.get(Number(req.params.id));
  if (!q) {
    if (req.file) removeUpload(req.file.filename);
    return res.status(404).json({ error: 'Savol topilmadi.' });
  }
  const text = String(req.body.text || '').trim();
  const parsed = parseOptionsInput(req.body.options);
  if (!text || parsed.error) {
    if (req.file) removeUpload(req.file.filename);
    return res.status(400).json({ error: !text ? 'Savol matnini kiriting.' : parsed.error });
  }
  let videoPath = q.video_path;
  let videoUrl = String(req.body.video_url || '').trim() || null;
  if (req.file) {
    removeUpload(q.video_path);
    videoPath = req.file.filename;
    videoUrl = null;
  } else if (req.body.remove_video === '1') {
    removeUpload(q.video_path);
    videoPath = null;
  } else if (videoUrl && videoPath) {
    removeUpload(videoPath);
    videoPath = null;
  }
  db.prepare('UPDATE questions SET text = ?, video_path = ?, video_url = ? WHERE id = ?').run(
    text,
    videoPath,
    videoPath ? null : videoUrl,
    q.id
  );
  saveOptions(q.id, parsed.list);
  notifyAdmins('questions');
  res.json({ ok: true });
});

app.delete('/api/admin/questions/:id', adminAuth, (req, res) => {
  const q = stmt.question.get(Number(req.params.id));
  if (!q) return res.status(404).json({ error: 'Savol topilmadi.' });
  db.prepare('DELETE FROM questions WHERE id = ?').run(q.id);
  removeUpload(q.video_path);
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
      options: q.options.map((o) => ({ ...o, chosen: ids.includes(o.id) })),
    };
  });
  const summary = allParticipants().find((x) => x.id === p.id);
  res.json({ participant: summary, questions: detail });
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

// ---------- Statik fayllar ----------
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d', fallthrough: false }));
app.get(['/admin', '/admin/'], (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html')));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use('/api', (req, res) => res.status(404).json({ error: 'Topilmadi' }));
app.use((req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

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
