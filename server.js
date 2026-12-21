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
const DEFAULT_TIME_LIMIT = 2000; // soniya — savolga standart javob vaqti
const MAX_TIME_LIMIT = 7 * 24 * 3600; // amalda cheklovsiz
const ADMIN_USERNAME = process.env.ADMIN_USERNAME || 'admin';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const MAX_VIDEO_MB = Number(process.env.MAX_VIDEO_MB) || 500;
const TEAM_NAME = process.env.TEAM_NAME || 'Uyda';
const SESSION_HOURS = Math.max(1, Number(process.env.SESSION_HOURS) || 24 * 30); // 30 kun; har kirishda yangilanadi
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
  // Asosiy (kind='main') savol yashirin — xodimlarga ham, statistikaga ham ko'rinmaydi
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
  answers: db.prepare(
    "SELECT a.* FROM answers a JOIN questions q ON q.id = a.question_id"
  ),
  answersOf: db.prepare(
    "SELECT a.* FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.participant_id = ?"
  ),
  countQuestions: db.prepare("SELECT COUNT(*) AS n FROM questions"),
  countAnswersOf: db.prepare(
    "SELECT COUNT(*) AS n FROM answers a JOIN questions q ON q.id = a.question_id WHERE a.participant_id = ?"
  ),
};

// Toifa ranglari (tartib bo'yicha)
const CAT_COLORS = ['#ff5000', '#2563eb', '#16a34a', '#9333ea', '#f59e0b', '#0891b2', '#db2777', '#65a30d'];
function loadCategories() {
  return stmt.categories.all().map((c, i) => ({
    id: c.id,
    name: c.name,
    result_text: c.result_text,
    goal_text: c.goal_text || '',
    points: Number(c.points) || 0,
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

const IMG_RE = /\.(jpe?g|png|gif|webp|avif|heic|bmp)$/i;
function loadQuestions(forAdmin) {
  const qs = stmt.questions.all();
  const byQ = new Map(qs.map((q) => [q.id, { options: [], videos: [], correct: 0 }]));
  for (const o of stmt.options.all()) {
    const b = byQ.get(o.question_id);
    if (!b) continue;
    const isImg = o.video_path && IMG_RE.test(o.video_path);
    const item = {
      id: o.id,
      text: o.text,
      video: o.video_path && !isImg ? '/uploads/' + o.video_path : null,
      image: isImg ? '/uploads/' + o.video_path : null,
    };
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
    const cover = v.cover_path ? '/uploads/' + v.cover_path : null;
    const kind = v.kind === 'image' ? 'image' : 'video';
    b.videos.push(
      v.video_path
        ? { id: v.id, type: 'file', kind, src: '/uploads/' + v.video_path, file: v.video_path, name: v.video_name || null, cover, cover_file: v.cover_path || null }
        : { id: v.id, type: 'url', kind: 'video', src: v.video_url, name: v.video_name || null, cover, cover_file: v.cover_path || null }
    );
  }
  return qs.map((q, i) => {
    const b = byQ.get(q.id);
    if (!forAdmin && q.kind === 'main') b.options = b.options.map((o) => ({ ...o, text: '' }));
    return {
      id: q.id,
      number: i + 1,
      kind: q.kind === 'main' ? 'main' : 'normal',
      text: q.text,
      time_limit: Number(q.time_limit) || DEFAULT_TIME_LIMIT,
      videos: b.videos,
      multiple: false,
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
  // Har bir javobdagi variantning toifasi sanaladi — eng ko'p to'plagan toifa natija bo'ladi
  const counts = new Map(ctx.cats.map((c) => [c.id, 0]));
  for (const a of answerList) {
    for (const id of parseIds(a.option_ids)) {
      const c = ctx.optCat.get(id);
      if (c && counts.has(c)) counts.set(c, counts.get(c) + 1);
    }
  }
  const total = [...counts.values()].reduce((n, x) => n + x, 0);
  if (!total) return null;
  const max = Math.max(...counts.values());
  const tied = ctx.cats.filter((c) => counts.get(c.id) === max);
  const win = tied[0];
  const pct = (id) => Math.round((counts.get(id) / total) * 100);
  const q = (c) => '«' + c.name + '»';
  const list = (arr) => (arr.length > 1 ? arr.slice(0, -1).map(q).join(', ') + ' va ' + q(arr[arr.length - 1]) : q(arr[0]));
  const others = ctx.cats.filter((c) => c.id !== win.id && counts.get(c.id) > 0);

  // --- Shaxsiy xulosa ---
  const parts = [];
  if (tied.length > 1) {
    parts.push(
      `Javoblaringizda ${list(tied)} fazilatlari teng darajada namoyon bo'ldi (har biri ${pct(win.id)}%) — siz ko'p qirrali xodimsiz!`
    );
    tied.forEach((c) => { if (c.result_text) parts.push(`${c.name}: ${c.result_text}`); });
  } else {
    if (pct(win.id) === 100) {
      parts.push(`Barcha javoblaringiz ${q(win)} toifasiga mos keldi! 🎯`);
    } else if (pct(win.id) >= 60) {
      parts.push(`Javoblaringizning ${pct(win.id)}% i ${q(win)} toifasiga mos — bu sizning yaqqol ustun fazilatingiz! 🎯`);
    } else {
      parts.push(
        `Javoblaringiz ko'proq ${q(win)} toifasiga mos (${pct(win.id)}%), lekin sizda ` +
          others.map((c) => `${q(c)} (${pct(c.id)}%)`).join(', ') +
          ` fazilatlari ham yaqqol ko'rinadi.`
      );
    }
    if (win.result_text) parts.push(win.result_text);
  }

  return {
    category: {
      id: win.id,
      name: tied.map((c) => c.name).join(' / '),
      result_text: win.result_text,
      color: win.color,
    },
    self: null,
    match: false,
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
  const cpm = ctx.cpm || catPointsMap();
  const det = list.map((a) => answerDetail(a, cpm));
  const timed = det.filter((d) => !d.timed_out && d.time_ms != null);
  return {
    points: round2(det.reduce((n, d) => n + d.points, 0)),
    avg_time_ms: timed.length ? Math.round(timed.reduce((n, d) => n + d.time_ms, 0) / timed.length) : null,
    timeouts: det.filter((d) => d.timed_out).length,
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
    result: r ? { id: r.category.id, name: r.category.name, color: r.category.color } : null,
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
  ctx.cpm = catPointsMap();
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
    const timed = list.filter((a) => !a.timed_out && a.time_ms != null);
    const catPicks = new Map(ctx.cats.map((c) => [c.id, 0]));
    for (const a of list) for (const id of parseIds(a.option_ids)) {
      const c = ctx.optCat.get(id);
      if (c && catPicks.has(c)) catPicks.set(c, catPicks.get(c) + 1);
    }
    return {
      avg_time_ms: timed.length ? Math.round(timed.reduce((n, a) => n + a.time_ms, 0) / timed.length) : null,
      timeouts: list.filter((a) => a.timed_out).length,
      time_limit: q.time_limit,
      videos: q.videos.length,
      cat_picks: ctx.cats.map((c) => ({ id: c.id, name: c.name, color: c.color, count: catPicks.get(c.id) })),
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
  // Reyting (ball bo'yicha) va umumiy ko'rsatkichlar
  ctx.cpm = catPointsMap();
  const summaries = participants.map((p) => participantSummary(p, questions.length, answersByP, cmap, ctx));
  const leaderboard = summaries
    .filter((p) => p.answered > 0)
    .sort((a, b) => b.points - a.points || (a.avg_time_ms || 1e9) - (b.avg_time_ms || 1e9))
    .slice(0, 10)
    .map((p) => ({ id: p.id, name: p.full_name, points: p.points, answered: p.answered, total: p.total, avg_time_ms: p.avg_time_ms, result: p.result, completed: p.completed }));
  const done = summaries.filter((p) => p.completed);
  const timedAll = answers.filter((a) => !a.timed_out && a.time_ms != null);
  const topRes = results.slice().sort((a, b) => b.count - a.count)[0];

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
        answer: a.timed_out && !ids.length ? '⏱ vaqt tugadi' : ids.map((id) => optText.get(id)).filter(Boolean).join(', ') + (a.timed_out ? ' (⏱ kech)' : ''),
        correct: set && set.size ? isCorrect(ids, set) : null,
        points: answerDetail(a, ctx.cpm).points,
        time_ms: a.timed_out ? null : a.time_ms,
        category: (() => {
          const c = ids.length ? catById.get(ctx.optCat.get(ids[0])) : null;
          return c ? { name: c.name, color: c.color } : null;
        })(),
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
      in_progress: summaries.filter((p) => !p.completed && p.answered > 0).length,
      avg_points: done.length ? round2(done.reduce((n, p) => n + p.points, 0) / done.length) : 0,
      max_points: summaries.reduce((m, p) => Math.max(m, p.points), 0),
      avg_time_ms: timedAll.length ? Math.round(timedAll.reduce((n, a) => n + a.time_ms, 0) / timedAll.length) : null,
      timeouts: answers.filter((a) => a.timed_out).length,
      top_category: topRes && topRes.count ? { name: topRes.name, color: topRes.color, count: topRes.count } : null,
    },
    leaderboard,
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
    if (/^(video|image)\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('Faqat video yoki rasm yuklash mumkin'));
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
    points: pointsOf(p.id),
  };
}
function pointsOf(pid) {
  const cpm = catPointsMap();
  return round2(stmt.answersOf.all(pid).reduce((n, a) => n + answerDetail(a, cpm).points, 0));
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

// ---------- Sovg'ali o'yin (viktorinadan oldin, to'g'ri javobli savollar) ----------
const prizeStmt = {
  questions: db.prepare('SELECT * FROM prize_questions ORDER BY position, id'),
  question: db.prepare('SELECT * FROM prize_questions WHERE id = ?'),
  options: db.prepare('SELECT * FROM prize_options ORDER BY question_id, position, id'),
  optionsOf: db.prepare('SELECT * FROM prize_options WHERE question_id = ? ORDER BY position, id'),
  answersOf: db.prepare('SELECT * FROM prize_answers WHERE participant_id = ?'),
  answersAll: db.prepare('SELECT * FROM prize_answers'),
  count: db.prepare('SELECT COUNT(*) AS n FROM prize_questions'),
};
function loadPrize(forAdmin) {
  const qs = prizeStmt.questions.all();
  const byQ = new Map(qs.map((q) => [q.id, []]));
  for (const o of prizeStmt.options.all()) {
    const l = byQ.get(o.question_id);
    if (l) l.push(forAdmin ? { id: o.id, text: o.text, is_correct: !!o.is_correct } : { id: o.id, text: o.text });
  }
  return qs.map((q, i) => ({ id: q.id, number: i + 1, text: q.text, options: byQ.get(q.id) }));
}
function prizeStateOf(p) {
  const total = prizeStmt.count.get().n;
  const qids = new Set(prizeStmt.questions.all().map((q) => q.id));
  const ans = prizeStmt.answersOf.all(p.id).filter((a) => qids.has(a.question_id));
  return { total, answered: ans.length, done: total === 0 || ans.length >= total };
}
// Viktorinani yakunlamagan va sovg'ali o'yinni tugatmagan xodim avval sovg'ali o'yinga javob beradi
function prizePending(p) {
  return !p.completed_at && !prizeStateOf(p).done;
}

app.get('/api/prize', participantAuth, (req, res) => {
  const p = req.participant;
  const seed = p.id * 31337 + 11;
  const questions = seededShuffle(loadPrize(false), seed).map((q) => ({
    ...q,
    options: seededShuffle(q.options, seed + q.id * 97),
  }));
  const answers = {};
  for (const a of prizeStmt.answersOf.all(p.id)) answers[a.question_id] = a.option_id;
  res.json({ questions, answers, ...prizeStateOf(p), completed: !!p.completed_at });
});

app.post('/api/prize/answer', participantAuth, (req, res) => {
  const p = req.participant;
  const q = prizeStmt.question.get(Number(req.body.question_id));
  if (!q) return res.status(404).json({ error: 'Savol topilmadi.' });
  const opt = prizeStmt.optionsOf.all(q.id).find((o) => o.id === Number(req.body.option_id));
  if (!opt) return res.status(400).json({ error: 'Javobni tanlang.' });
  // Javob bir marta beriladi
  db.prepare(
    `INSERT OR IGNORE INTO prize_answers (participant_id, question_id, option_id, is_correct, answered_ms)
     VALUES (?, ?, ?, ?, ?)`
  ).run(p.id, q.id, opt.id, opt.is_correct ? 1 : 0, Date.now());
  notifyAdmins('prize', { participant_id: p.id });
  res.json({ ok: true, ...prizeStateOf(p) });
});

function buildPrize() {
  const qs = loadPrize(true);
  const qids = new Set(qs.map((q) => q.id));
  const optInfo = new Map();
  qs.forEach((q) => q.options.forEach((o) => optInfo.set(o.id, o)));
  const byP = new Map();
  for (const a of prizeStmt.answersAll.all()) {
    if (!qids.has(a.question_id)) continue;
    if (!byP.has(a.participant_id)) byP.set(a.participant_id, []);
    byP.get(a.participant_id).push(a);
  }
  const participants = stmt.participants.all();
  const rows = participants
    .filter((p) => byP.has(p.id))
    .map((p) => {
      const list = byP.get(p.id);
      const cells = qs.map((q) => {
        const a = list.find((x) => x.question_id === q.id);
        if (!a) return null;
        const o = optInfo.get(a.option_id);
        return { text: o ? o.text : '—', correct: !!a.is_correct, at_ms: a.answered_ms };
      });
      const done = qs.length > 0 && list.length >= qs.length;
      const okTimes = list.filter((a) => a.is_correct).map((a) => a.answered_ms).sort((a, b) => a - b);
      const lastMs = Math.max(...list.map((a) => a.answered_ms));
      return {
        // shu guruhga (nechta to'g'ri) yetib kelgan vaqt — oxirgi to'g'ri javob soati
        at_ms: okTimes.length ? okTimes[okTimes.length - 1] : lastMs,
        id: p.id,
        name: p.first_name + ' ' + p.last_name,
        answered: list.length,
        correct: list.filter((a) => a.is_correct).length,
        done,
        done_ms: done ? Math.max(...list.map((a) => a.answered_ms)) : null,
        last_ms: Math.max(...list.map((a) => a.answered_ms)),
        cells,
      };
    });
  // Har bir javobdan keyin darhol: nechta to'g'ri topgan bo'lsa o'sha guruhda turadi
  // (1-savolni topdi → "1 ta", keyin 2-sini topsa → "2 ta" ga o'tadi). Ichida — kim ertaroq yetgan bo'lsa yuqorida.
  const groups = [];
  for (let k = qs.length; k >= 0; k--) {
    groups.push({
      correct: k,
      people: rows.filter((r) => r.answered > 0 && r.correct === k).sort((a, b) => a.at_ms - b.at_ms),
    });
  }
  const done = rows.filter((r) => r.done);
  return {
    questions: qs,
    rows: rows.sort((a, b) => b.last_ms - a.last_ms),
    groups,
    totals: {
      participants: participants.length,
      started: rows.length,
      done: done.length,
      in_progress: rows.length - done.length,
      perfect: done.filter((r) => r.correct === qs.length).length,
      questions: qs.length,
    },
  };
}

function parsePrizeInput(body) {
  const text = String((body && body.text) || '').trim().slice(0, 1000);
  if (!text) return { error: 'Savol matnini kiriting.' };
  const raw = Array.isArray(body.options) ? body.options : [];
  const options = raw
    .map((o) => ({ id: Number(o && o.id) || null, text: String((o && o.text) || '').trim().slice(0, 500), is_correct: !!(o && o.is_correct) }))
    .filter((o) => o.text)
    .slice(0, 8);
  if (options.length < 2) return { error: 'Kamida 2 ta variant kiriting.' };
  const ci = options.findIndex((o) => o.is_correct);
  options.forEach((o, i) => { o.is_correct = i === (ci < 0 ? 0 : ci); });
  return { text, options };
}
const savePrizeQuestion = db.transaction((qid, data) => {
  db.prepare('UPDATE prize_questions SET text = ? WHERE id = ?').run(data.text, qid);
  const existing = new Set(prizeStmt.optionsOf.all(qid).map((o) => o.id));
  const keep = new Set();
  data.options.forEach((o, i) => {
    if (o.id && existing.has(o.id)) {
      db.prepare('UPDATE prize_options SET text = ?, is_correct = ?, position = ? WHERE id = ?').run(o.text, o.is_correct ? 1 : 0, i, o.id);
      keep.add(o.id);
    } else {
      keep.add(
        db.prepare('INSERT INTO prize_options (question_id, text, is_correct, position) VALUES (?, ?, ?, ?)')
          .run(qid, o.text, o.is_correct ? 1 : 0, i).lastInsertRowid
      );
    }
  });
  for (const id of existing) if (!keep.has(id)) db.prepare('DELETE FROM prize_options WHERE id = ?').run(id);
  // To'g'ri javob o'zgargan bo'lsa — berilgan javoblar qayta baholanadi
  db.prepare(
    `UPDATE prize_answers SET is_correct = COALESCE((SELECT is_correct FROM prize_options o WHERE o.id = prize_answers.option_id), 0)
     WHERE question_id = ?`
  ).run(qid);
});

app.get('/api/admin/prize', adminAuth, (req, res) => res.json(buildPrize()));
app.post('/api/admin/prize/questions', adminAuth, (req, res) => {
  const data = parsePrizeInput(req.body || {});
  if (data.error) return res.status(400).json({ error: data.error });
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM prize_questions').get().p;
  const id = db.prepare('INSERT INTO prize_questions (text, position) VALUES (?, ?)').run(data.text, pos).lastInsertRowid;
  savePrizeQuestion(id, data);
  notifyAdmins('prize');
  res.json({ ok: true, id });
});
app.put('/api/admin/prize/questions/:id', adminAuth, (req, res) => {
  const q = prizeStmt.question.get(Number(req.params.id));
  if (!q) return res.status(404).json({ error: 'Savol topilmadi.' });
  const data = parsePrizeInput(req.body || {});
  if (data.error) return res.status(400).json({ error: data.error });
  savePrizeQuestion(q.id, data);
  notifyAdmins('prize');
  res.json({ ok: true });
});
app.delete('/api/admin/prize/questions/:id', adminAuth, (req, res) => {
  db.prepare('DELETE FROM prize_questions WHERE id = ?').run(Number(req.params.id));
  notifyAdmins('prize');
  res.json({ ok: true });
});

// ---------- Taymer va ball (Kahoot uslubi) ----------
// Tezlik bali: darhol javob — TIME_POINTS_MAX, vaqt oxirida — yarmi, vaqt tugasa — 0.
// Toifa bali: tanlangan variant toifasining bali (Oddiy xodim 1, Lider 2, Rahbar 3 — Toifalar bo'limida o'zgartiriladi).
const TIME_POINTS_MAX = Math.max(0, Number(process.env.TIME_POINTS_MAX) || 3);
const GRACE_MS = 1500; // tarmoq kechikishi uchun
const startStmt = {
  get: db.prepare('SELECT started_ms FROM question_starts WHERE participant_id = ? AND question_id = ?'),
  ins: db.prepare('INSERT OR IGNORE INTO question_starts (participant_id, question_id, started_ms) VALUES (?, ?, ?)'),
  answer: db.prepare('SELECT * FROM answers WHERE participant_id = ? AND question_id = ?'),
};
function catPointsMap() {
  const pts = new Map(loadCategories().map((c) => [c.id, c.points]));
  const m = new Map();
  for (const o of stmt.options.all()) m.set(o.id, o.category_id && pts.has(o.category_id) ? pts.get(o.category_id) : 0);
  return m;
}
const round2 = (n) => Math.round(n * 100) / 100;
function answerDetail(a, cpm) {
  if (!a) return null;
  const ids = parseIds(a.option_ids);
  const catPts = ids.reduce((n, id) => n + (cpm.get(id) || 0), 0);
  return {
    option_ids: ids,
    time_ms: a.time_ms,
    timed_out: !!a.timed_out,
    time_points: round2(a.time_points || 0),
    cat_points: round2(catPts),
    points: round2((a.time_points || 0) + catPts),
  };
}
function limitOf(q) {
  return (Number(q.time_limit) || DEFAULT_TIME_LIMIT) * 1000;
}
function saveAnswer(p, q, ids, timedOut, elapsed) {
  const limit = limitOf(q);
  const tp = timedOut ? 0 : round2(TIME_POINTS_MAX * (1 - 0.5 * Math.min(1, Math.max(0, elapsed) / limit)));
  db.prepare(
    `INSERT OR IGNORE INTO answers (participant_id, question_id, option_ids, time_ms, time_points, timed_out)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(p.id, q.id, JSON.stringify(ids), Math.round(Math.min(elapsed, limit)), tp, timedOut ? 1 : 0);
}

function seededShuffle(arr, seed) {
  let a = seed >>> 0 || 1;
  const rnd = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = arr.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
// Har bir xodim uchun videolar va variantlar aralash tartibda (sahifa yangilansa ham o'zgarmaydi).
// Variant "2-video" kabi nomlangan yoki videoga bog'langan bo'lsa — yangi o'rindagi raqam bilan qayta nomlanadi.
function shuffleForParticipant(q, pid) {
  const seed = pid * 7919 + q.id * 104729;
  const order = seededShuffle(q.videos.map((_, i) => i), seed + 3);
  const videos = order.map((i) => q.videos[i]);
  const newPos = new Map(order.map((orig, pos) => [orig, pos]));
  const label = (v, pos) => pos + 1 + '-' + (v.kind === 'image' ? 'rasm' : 'video');
  const options = q.options.map((o) => {
    let orig = o.video ? q.videos.findIndex((v) => v.src === o.video) : -1;
    if (orig < 0) {
      const m = String(o.text).trim().match(/^(\d+)\s*-?\s*(video|rasm)$/i);
      if (m && Number(m[1]) >= 1 && Number(m[1]) <= q.videos.length) orig = Number(m[1]) - 1;
    }
    if (orig < 0 || !newPos.has(orig)) return o;
    const pos = newPos.get(orig);
    return { ...o, text: label(q.videos[orig], pos), media_index: pos };
  });
  return { ...q, videos, options: seededShuffle(options, seed + 17) };
}
app.get('/api/quiz', participantAuth, (req, res) => {
  const p = req.participant;
  const all = loadQuestions(false).map((q) => shuffleForParticipant(q, p.id));
  const questions = [
    ...all.filter((q) => q.kind === 'main'),
    ...seededShuffle(all.filter((q) => q.kind !== 'main'), p.id * 6151 + 29),
  ].map((q, i) => ({ ...q, number: i + 1 }));
  const cpm = catPointsMap();
  const answers = {};
  for (const a of stmt.answersOf.all(p.id)) answers[a.question_id] = answerDetail(a, cpm);
  // Boshlangan, lekin javob berilmagan savollar uchun qolgan vaqt
  const running = {};
  for (const q of questions) {
    if (answers[q.id]) continue;
    const st = startStmt.get.get(p.id, q.id);
    if (st) running[q.id] = Math.max(0, q.time_limit * 1000 - (Date.now() - st.started_ms));
  }
  res.json({ participant: progressOf(p), questions, answers, running, time_points_max: TIME_POINTS_MAX, prize_pending: prizePending(p) });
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

function questionFor(req, res) {
  const p = req.participant;
  if (p.completed_at) {
    res.status(400).json({ error: 'Siz viktorinani yakunlagansiz.' });
    return null;
  }
  if (prizePending(p)) {
    res.status(409).json({ error: 'Avval sovg\'ali o\'yin savollariga javob bering.', prize: true });
    return null;
  }
  const q = stmt.question.get(Number(req.body.question_id));
  if (!q) {
    res.status(404).json({ error: 'Savol topilmadi.' });
    return null;
  }
  return q;
}
function answerResponse(p, q, extra) {
  const a = startStmt.answer.get(p.id, q.id);
  const done = markCompletedIfDone(p);
  return { ok: true, answer: answerDetail(a, catPointsMap()), participant: progressOf(stmt.participant.get(p.id)), completed: done, ...extra };
}

// "Javob berish" bosildi — taymer serverda boshlanadi
app.post('/api/start', participantAuth, (req, res) => {
  const p = req.participant;
  const q = questionFor(req, res);
  if (!q) return;
  if (startStmt.answer.get(p.id, q.id)) return res.json(answerResponse(p, q, { already: true }));
  startStmt.ins.run(p.id, q.id, Date.now());
  const started = startStmt.get.get(p.id, q.id).started_ms;
  const remaining = limitOf(q) - (Date.now() - started);
  // Vaqt tugagan bo'lsa ham xodim javob beradi — faqat tezlik bali berilmaydi
  notifyAdmins('start', { participant_id: p.id });
  res.json({ ok: true, remaining_ms: Math.max(0, remaining), limit_ms: limitOf(q) });
});

app.post('/api/answer', participantAuth, (req, res) => {
  const p = req.participant;
  const q = questionFor(req, res);
  if (!q) return;
  // Javob bir marta beriladi — o'zgartirib bo'lmaydi
  if (startStmt.answer.get(p.id, q.id)) return res.json(answerResponse(p, q, { already: true }));

  const st = startStmt.get.get(p.id, q.id);
  const elapsed = st ? Date.now() - st.started_ms : limitOf(q);
  const valid = new Set(stmt.optionsOf.all(q.id).map((o) => o.id));
  const ids = [...new Set((Array.isArray(req.body.option_ids) ? req.body.option_ids : []).map(Number))].filter((id) =>
    valid.has(id)
  ).slice(0, 1);
  const timedOut = elapsed > limitOf(q) + GRACE_MS;
  if (ids.length === 0) return res.status(400).json({ error: 'Javobni tanlang.' });

  saveAnswer(p, q, ids, timedOut, elapsed);
  notifyAdmins('answer', { participant_id: p.id });
  res.json(answerResponse(p, q, {}));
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

// Admin sahifasi ochilganda (F5, qayta ishga tushirish) sessiya muddati yangilanadi — chiqib ketmaydi
app.get('/api/admin/me', adminAuth, (req, res) => {
  const secure = req.secure ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(makeSession())}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_HOURS * 3600}${secure}`
  );
  res.json({ ok: true, username: ADMIN_USERNAME, team: TEAM_NAME });
});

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
  `SELECT 1 FROM question_videos WHERE video_path = @f OR cover_path = @f
   UNION ALL SELECT 1 FROM options WHERE video_path = @f LIMIT 1`
);
function filesOfQuestion(qid) {
  return db
    .prepare(
      `SELECT video_path AS f FROM question_videos WHERE question_id = @q AND video_path IS NOT NULL
       UNION SELECT cover_path FROM question_videos WHERE question_id = @q AND cover_path IS NOT NULL
       UNION SELECT video_path FROM options WHERE question_id = @q AND video_path IS NOT NULL`
    )
    .all({ q: qid })
    .map((r) => r.f);
}
function removeUnreferenced(files) {
  for (const f of files) if (f && !refStmt.get({ f })) removeUpload(f);
}

// Hech qayerga biriktirilmagan, 24 soatdan eski fayllarni tozalash
function sweepUploads() {
  try {
    const ref = new Set(
      db
        .prepare(
          `SELECT video_path AS f FROM question_videos WHERE video_path IS NOT NULL
           UNION SELECT cover_path FROM question_videos WHERE cover_path IS NOT NULL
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
    res.json({
      file: req.file.filename,
      src: '/uploads/' + req.file.filename,
      name: name.slice(0, 200),
      kind: /^image\//.test(req.file.mimetype) ? 'image' : 'video',
    });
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
      const isImg = /\.(jpe?g|png|gif|webp|avif|heic|bmp)$/i.test(f);
      const cover = v.cover ? validFile(v.cover) : null;
      videos.push({ file: f, url: null, name: v.name ? String(v.name).slice(0, 200) : null, kind: isImg ? 'image' : 'video', cover: isImg ? null : cover });
    } else if (v && v.url) {
      const u = String(v.url).trim().slice(0, 1000);
      if (!/^https?:\/\//i.test(u)) return { error: 'Video havolasi http:// yoki https:// bilan boshlanishi kerak.' };
      videos.push({ file: null, url: u, name: v.name ? String(v.name).slice(0, 200) : null, kind: 'video', cover: v.cover ? validFile(v.cover) : null });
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
  const tl = Math.round(Number(body.time_limit) || DEFAULT_TIME_LIMIT);
  const time_limit = Math.min(MAX_TIME_LIMIT, Math.max(5, tl));
  return { text, videos, options, time_limit };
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
  db.prepare('UPDATE questions SET text = ?, time_limit = ?, video_path = NULL, video_url = NULL WHERE id = ?').run(
    data.text,
    data.time_limit,
    qid
  );
  db.prepare('DELETE FROM question_videos WHERE question_id = ?').run(qid);
  const ins = db.prepare(
    `INSERT INTO question_videos (question_id, video_path, video_url, video_name, kind, cover_path, position)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  data.videos.forEach((v, i) => ins.run(qid, v.file, v.url, v.name, v.kind, v.cover, i));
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
      db.prepare('UPDATE questions SET text = ?, time_limit = ? WHERE id = ?').run(text, data.time_limit, q.id);
      const imgs = Array.isArray(req.body.option_images) ? req.body.option_images : [];
      const setImg = db.prepare('UPDATE options SET video_path = ?, video_name = NULL WHERE id = ? AND question_id = ?');
      for (const it of imgs) {
        const f = it && it.file ? validFile(it.file) : null;
        setImg.run(f && IMG_RE.test(f) ? f : null, Number(it && it.id), q.id);
      }
      db.prepare('DELETE FROM question_videos WHERE question_id = ?').run(q.id);
      const ins = db.prepare(
        'INSERT INTO question_videos (question_id, video_path, video_url, video_name, kind, cover_path, position) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      data.videos.forEach((v, i) => ins.run(q.id, v.file, v.url, v.name, v.kind, v.cover, i));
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
  const cpmD = catPointsMap();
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
      detail: a ? answerDetail(a, cpmD) : null,
      time_limit: q.time_limit,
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
  const points = Math.max(0, Math.min(100, Number(body && body.points) || 0));
  if (!name) return { error: 'Toifa nomini kiriting.' };
  return { name, text, goal, points };
}
app.post('/api/admin/categories', adminAuth, (req, res) => {
  const c = cleanCategory(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM categories').get().p;
  const id = db.prepare('INSERT INTO categories (name, result_text, goal_text, points, position) VALUES (?, ?, ?, ?, ?)').run(c.name, c.text, c.goal, c.points, pos)
    .lastInsertRowid;
  syncMainQuestion();
  notifyAdmins('questions');
  res.json({ ok: true, id });
});
app.put('/api/admin/categories/:id', adminAuth, (req, res) => {
  const c = cleanCategory(req.body);
  if (c.error) return res.status(400).json({ error: c.error });
  const r = db
    .prepare('UPDATE categories SET name = ?, result_text = ?, points = ? WHERE id = ?')
    .run(c.name, c.text, c.points, Number(req.params.id));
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
const DISPLAY_MODES = ['overview', 'prize', 'results', 'leaderboard', 'live', 'question', 'qr'];
function getDisplay() {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'display'").get();
    const d = row ? JSON.parse(row.value) : null;
    if (d && DISPLAY_MODES.includes(d.mode)) return { ...d, show_prize: d.show_prize !== false, prize_filter: Number(d.prize_filter) || 0 };
  } catch { /* ignore */ }
  return { mode: 'overview', question_id: null, show_prize: true, prize_filter: 0 };
}
app.get('/api/admin/display', adminAuth, (req, res) => {
  const display = getDisplay();
  const out = { display, stats: buildStats(), team: TEAM_NAME, url: publicUrl(req) };
  if (display.mode === 'live' || req.query.matrix) out.matrix = buildMatrix();
  if (display.mode === 'prize' || (display.mode === 'overview' && display.show_prize) || req.query.prize) out.prize = buildPrize();
  res.json(out);
});
app.post('/api/admin/display', adminAuth, (req, res) => {
  const mode = String((req.body && req.body.mode) || '');
  if (!DISPLAY_MODES.includes(mode)) return res.status(400).json({ error: 'Noto\'g\'ri rejim.' });
  const qid = mode === 'question' ? Number(req.body.question_id) : null;
  if (mode === 'question' && !stmt.questions.all().some((x) => x.id === qid)) return res.status(400).json({ error: 'Savol topilmadi.' });
  const show_prize = typeof req.body.show_prize === 'boolean' ? req.body.show_prize : getDisplay().show_prize;
  const pf = req.body.prize_filter;
  const prize_filter = pf === undefined ? getDisplay().prize_filter : Math.max(0, Math.min(50, Math.round(Number(pf) || 0)));
  const value = JSON.stringify({ mode, question_id: qid, show_prize, prize_filter });
  db.prepare("INSERT INTO settings (key, value) VALUES ('display', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
  notifyAdmins('display');
  res.json({ ok: true, display: getDisplay() });
});

// ---------- Admin: javoblar jadvali ----------
app.get('/api/admin/matrix', adminAuth, (req, res) => res.json(buildMatrix()));
function buildMatrix() {
  const questions = loadQuestions(true);
  const ctx = resultContext();
  ctx.cpm = catPointsMap();
  const cmap = correctMap();
  const catById = new Map(ctx.cats.map((c) => [c.id, c]));
  const answersByP = answersGrouped();
  const optInfo = new Map();
  questions.forEach((q) =>
    q.options.forEach((o, i) => optInfo.set(o.id, { letter: 'ABCDEFGHIJ'[i] || String(i + 1), text: o.text, cat: o.category_id }))
  );
  const rows = stmt.participants.all().map((p) => {
    const sum = participantSummary(p, questions.length, answersByP, cmap, ctx);
    const byQ = new Map((answersByP.get(p.id) || []).map((a) => [a.question_id, a]));
    const cells = questions.map((q) => {
      const a = byQ.get(q.id);
      if (!a) return startStmt.get.get(p.id, q.id) ? { state: 'running' } : null;
      const d = answerDetail(a, ctx.cpm);
      const o = d.option_ids.length ? optInfo.get(d.option_ids[0]) : null;
      const c = o && o.cat ? catById.get(o.cat) : null;
      return {
        state: d.timed_out ? (d.option_ids.length ? 'late' : 'timeout') : 'done',
        letter: o ? o.letter : null,
        text: o ? o.text : null,
        category: c ? { name: c.name, color: c.color } : null,
        points: d.points,
        time_ms: d.time_ms,
        at: a.answered_at,
      };
    });
    return { ...sum, cells };
  });
  return {
    questions: questions.map((q) => ({ id: q.id, number: q.number, text: q.text })),
    categories: ctx.cats.map((c) => ({ id: c.id, name: c.name, color: c.color, points: c.points })),
    rows,
  };
}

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
