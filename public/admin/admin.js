(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let current = 'stats';
  let socket = null;
  let participants = [];
  let questions = [];
  let categories = [];
  let maxVideoMb = 500;
  let drawing = false;
  let editorOpen = false;
  let lastFeedKey = '';

  // ---------- Yordamchilar ----------
  async function api(path, opts) {
    opts = opts || {};
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: 'same-origin',
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (res.status === 401 && path !== '/api/admin/login') {
      showLogin();
      throw new Error(data.error || 'Kirish talab qilinadi');
    }
    if (!res.ok) throw new Error(data.error || 'Xatolik yuz berdi');
    return data;
  }

  let toastTimer;
  function toast(msg, isErr) {
    const t = $('toast');
    t.textContent = msg;
    t.className = 'toast' + (isErr ? ' err' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
  }

  function fmtTime(s) {
    if (!s) return '';
    const d = new Date(s.replace(' ', 'T') + 'Z');
    if (isNaN(d)) return s;
    return d.toLocaleString('uz-UZ', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' });
  }

  function openModal(html) {
    $('modal-body').innerHTML = html;
    $('modal').hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    $('modal').hidden = true;
    $('modal-body').innerHTML = '';
    document.body.style.overflow = '';
    editorOpen = false;
  }
  $('modal').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('modal').hidden) closeModal(); });

  // ---------- Kirish ----------
  function showLogin() {
    $('app').hidden = true;
    $('login').hidden = false;
    if (socket) { socket.disconnect(); socket = null; }
    setTimeout(() => $('lg-user').focus(), 50);
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lg-error').textContent = '';
    try {
      await api('/api/admin/login', { method: 'POST', body: { username: $('lg-user').value, password: $('lg-pass').value } });
      $('lg-pass').value = '';
      startApp();
    } catch (err) {
      $('lg-error').textContent = err.message;
    }
  });

  $('logout').addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    showLogin();
  });

  // Server vaqtincha javob bermasa (qayta ishga tushirish, tarmoq) — login so'ralmaydi, qayta urinadi.
  // Login oynasi faqat sessiya haqiqatan tugaganda (401) ochiladi.
  async function boot(attempt) {
    attempt = attempt || 0;
    let res;
    try {
      res = await fetch('/api/admin/me', { credentials: 'same-origin', cache: 'no-store' });
    } catch (e) {
      res = null;
    }
    if (res && res.ok) {
      $('boot-wait') && ($('boot-wait').hidden = true);
      return startApp();
    }
    if (res && res.status === 401) {
      $('boot-wait') && ($('boot-wait').hidden = true);
      return showLogin();
    }
    showBootWait();
    setTimeout(() => boot(attempt + 1), Math.min(5000, 1000 + attempt * 500));
  }
  function showBootWait() {
    let el = $('boot-wait');
    if (!el) {
      el = document.createElement('div');
      el.id = 'boot-wait';
      el.className = 'boot-wait';
      el.innerHTML = '<div class="spinner"></div><b>Serverga ulanmoqda...</b><small>Biroz kuting, sahifa o\'zi ochiladi</small>';
      document.body.appendChild(el);
    }
    el.hidden = false;
  }

  function startApp() {
    $('login').hidden = true;
    $('app').hidden = false;
    connectSocket();
    let tab = 'stats';
    try { tab = localStorage.getItem('uyda_admin_tab') || 'stats'; } catch (e) { /* ignore */ }
    switchTab(tab);
  }

  // ---------- Real vaqt ----------
  let refreshTimer;
  function connectSocket() {
    if (socket || typeof io === 'undefined') return;
    socket = io('/admin', { transports: ['websocket', 'polling'] });
    socket.on('connect', () => $('live').classList.add('on'));
    socket.io.on('reconnect', () => refresh('questions')); // uzilishdan keyin o'tkazib yuborilganlarni olish
    socket.on('disconnect', () => $('live').classList.remove('on'));
    socket.on('connect_error', () => $('live').classList.remove('on'));
    // Real vaqt: kutishsiz darhol yangilanadi
    socket.on('changed', (ev) => refresh(ev && ev.type));
  }

  function refresh(type) {
    if (current === 'stats') loadStats();
    else if (current === 'participants') loadParticipants();
    else if (current === 'draw' && !drawing) loadDraw();
    else if (current === 'questions' && !editorOpen && type === 'questions') loadQuestions();
    else if (current === 'categories' && type === 'questions' && !catDirty()) loadCategories();
    else if (current === 'tablo') loadTablo();
    else if (current === 'matrix') loadMatrix();
    else if (current === 'prize') loadPrizeTab();
  }

  // ---------- Tablar ----------
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });

  function switchTab(tab) {
    if (!['stats', 'prize', 'questions', 'categories', 'participants', 'matrix', 'draw', 'qr', 'tablo'].includes(tab)) tab = 'stats';
    current = tab;
    try { localStorage.setItem('uyda_admin_tab', tab); } catch (e) { /* ignore */ }
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + tab; });
    if (tab === 'stats') loadStats();
    if (tab === 'questions') loadQuestions();
    if (tab === 'participants') loadParticipants();
    if (tab === 'draw') loadDraw();
    if (tab === 'qr') loadQr();
    if (tab === 'categories') loadCategories();
    if (tab === 'tablo') loadTablo();
    if (tab === 'matrix') loadMatrix();
    if (tab === 'prize') loadPrizeTab();
  }

  function fullscreen(el) {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  }
  $('fullscreen').addEventListener('click', () => fullscreen($('tab-stats')));
  $('draw-fullscreen').addEventListener('click', () => fullscreen($('draw-stage')));

  // ---------- Statistika ----------
  // go: 'done' | 'progress' | 'starred' | 'won' | 'all' — ishtirokchilar filtri; 'questions' — savollar bo'limi
  function card(label, value, accent, go) {
    const on = go && current === 'participants' && $('p-filter').value === go;
    return `<button type="button" class="card${accent ? ' accent' : ''}${on ? ' on' : ''}" ${go ? `data-go="${go}"` : ''}>
      <div class="label">${esc(label)}</div><div class="value">${esc(value)}</div>
      ${go ? `<div class="card-more">${go === 'questions' ? 'Savollarni ko\'rish' : 'Ro\'yxatni ko\'rish'} →</div>` : ''}</button>`;
  }

  document.addEventListener('click', (e) => {
    const c = e.target.closest('.card[data-go]');
    if (!c) return;
    const go = c.dataset.go;
    if (go === 'questions') return switchTab('questions');
    $('p-filter').value = go;
    $('p-search').value = '';
    if (current === 'participants') loadParticipants();
    else switchTab('participants');
    setTimeout(() => $('p-filter').scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
  });

  function catTag(c) {
    return c ? `<span class="cat-tag" style="--c:${esc(c.color)}">${esc(c.name)}</span>` : '';
  }

  // Savol bo'yicha toifalar ulushi (bitta chiziq)
  function catStack(list) {
    const total = (list || []).reduce((n, c) => n + c.count, 0);
    if (!total) return '';
    return `<div class="cat-stack">${list
      .filter((c) => c.count)
      .map((c) => `<i style="--c:${esc(c.color)};flex:${c.count}" title="${esc(c.name)}: ${c.count}">${Math.round((c.count / total) * 100)}%</i>`)
      .join('')}</div><div class="cat-stack-legend">${list
      .map((c) => `${catTag(c)} <b>${c.count}</b>`)
      .join(' &nbsp; ')}</div>`;
  }

  function resultsHtml(results, completed, selfMatch) {
    const max = Math.max(1, completed);
    return `<div class="sq results-box"><div class="sq-head"><div class="sq-num">🏆</div><div>
      <div class="sq-title">Natijalar — yakunlaganlar qaysi toifaga chiqdi</div>
      <div class="sq-meta">Yakunlaganlar: ${completed}${selfMatch && selfMatch.total ? ` · o'zini javoblariga mos baholaganlar: <b>${selfMatch.match}/${selfMatch.total}</b>` : ''}</div></div></div>${results
        .map((r) => {
          const pct = Math.round((r.count / max) * 100);
          const people = r.people.length
            ? `<details class="people"><summary>👤 ${r.people.length} kishi — ko'rish</summary><div class="chips">${r.people
                .map((n) => `<span>${esc(n)}</span>`)
                .join('')}</div></details>`
            : '';
          return `<div class="bar-row" style="--c:${esc(r.color)}"><div class="bar-top"><span class="t">${catTag(r)}</span>
            <span class="n">${r.count} · ${pct}%</span></div><div class="bar"><i style="width:${pct}%"></i></div>${people}</div>`;
        })
        .join('')}</div>`;
  }

  // soniya → "33:20" yoki "1:05:00"
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
  }
  const fmtPts = (n) => (Math.round((Number(n) || 0) * 10) / 10).toString().replace('.', ',');
  const fmtSec = (ms) => (ms == null ? '—' : (Math.round(ms / 100) / 10).toString().replace('.', ',') + ' s');
  const medal = (i) => ['🥇', '🥈', '🥉'][i] || i + 1;

  function leaderHtml(list) {
    if (!list.length) return '';
    return `<div class="sq leader"><div class="sq-head"><div class="sq-num">🏅</div><div>
      <div class="sq-title">Reyting — eng ko'p ball to'plaganlar</div>
      <div class="sq-meta">Ball = tezlik bali + tanlangan javob toifasining bali</div></div></div>
      <ol class="lb-list">${list
        .map(
          (p, i) => `<li data-pid="${p.id}"><span class="lb-rank">${medal(i)}</span>
            <span class="lb-name"><b>${esc(p.name)}</b>${p.result ? catTag(p.result) : ''}
              <small class="muted">${p.answered}/${p.total} javob · o'rtacha ${fmtSec(p.avg_time_ms)}</small></span>
            <span class="lb-pts">${fmtPts(p.points)}</span></li>`
        )
        .join('')}</ol></div>`;
  }
  document.addEventListener('click', (e) => {
    const li = e.target.closest('[data-pid]');
    if (li) openParticipant(Number(li.dataset.pid));
  });

  async function loadStats() {
    let s;
    try { s = await api('/api/admin/stats'); } catch (e) { return; }
    const t = s.totals;
    $('stat-cards').innerHTML =
      card('Ishtirokchilar', t.participants, true, 'all') +
      card('Yakunlaganlar', t.completed, false, 'done') +
      card('Yulduzchalilar ⭐', t.starred, false, 'starred') +
      card('Jarayonda', t.in_progress, false, 'progress') +
      card('O\'rtacha ball', fmtPts(t.avg_points), false) +
      card('Eng yuqori ball', fmtPts(t.max_points), false) +
      card('O\'rtacha javob vaqti', fmtSec(t.avg_time_ms), false) +
      card('Vaqti tugaganlar ⏱', t.timeouts, false) +
      card('Savollar', t.questions, false, 'questions') +
      (t.top_category ? card('Ko\'p chiqqan toifa', t.top_category.name + ' (' + t.top_category.count + ')', false, 'done') : '');
    $('leaderboard').innerHTML = leaderHtml(s.leaderboard || []);

    if (!s.questions.length) {
      $('stat-questions').innerHTML = '<div class="sq"><p class="muted">Hali savollar qo\'shilmagan. "Savollar" bo\'limidan qo\'shing.</p></div>';
    } else {
      $('stat-questions').innerHTML = s.questions
        .map((q) => {
          const max = Math.max(1, q.answered);
          const rows = q.options
            .map((o, i) => {
              const pct = Math.round((o.count / max) * 100);
              const people = o.people.length
                ? `<details class="people"><summary>👤 ${o.people.length} kishi — ko'rish</summary><div class="chips">${o.people
                    .map((n) => `<span>${esc(n)}</span>`)
                    .join('')}</div></details>`
                : '';
              return `<div class="bar-row${o.is_correct ? ' correct' : ''}" ${o.category ? `style="--c:${esc(o.category.color)}"` : ''}>
                <div class="bar-top"><span class="t">${LETTERS[i] || i + 1}. ${esc(o.text)}${catTag(o.category)}${o.is_correct ? '<span class="tag-ok">✓ To\'g\'ri</span>' : ''}</span>
                <span class="n">${o.count} · ${pct}%</span></div>
                <div class="bar"><i style="width:${pct}%"></i></div>${people}</div>`;
            })
            .join('');
          const cp = q.answered ? Math.round((q.correct / q.answered) * 100) : 0;
          return `<div class="sq">
            <div class="sq-head"><div class="sq-num">${q.number}</div><div>
              <div class="sq-title">${esc(q.text)}</div>
              <div class="sq-meta">Javob berdi: <b>${q.answered}</b> · o'rtacha vaqt: <b>${fmtSec(q.avg_time_ms)}</b> / ${fmtClock(q.time_limit)}${
                q.timeouts ? ` · ⏱ vaqti tugagan: <b>${q.timeouts}</b>` : ''
              }</div>
            </div></div>${catStack(q.cat_picks)}${rows}</div>`;
        })
        .join('');
      $('stat-questions').insertAdjacentHTML('afterbegin', resultsHtml(s.results, t.completed, s.self_match));
    }

    const key = s.recent.length ? s.recent[0].name + s.recent[0].at + s.recent[0].question : '';
    const isNew = lastFeedKey && key !== lastFeedKey;
    lastFeedKey = key;
    $('feed').innerHTML = s.recent.length
      ? s.recent
          .map(
            (r, i) => `<li class="${r.correct === null ? '' : r.correct ? 'ok' : 'bad'}${isNew && i === 0 ? ' new' : ''}">
              <span class="who">${esc(r.name)}</span> — ${r.question}-savol: <b>${esc(r.answer)}</b> ${r.category ? catTag(r.category) : ''}
              <div class="when">${esc(fmtTime(r.at))} · <b>+${fmtPts(r.points)} ball</b>${r.time_ms != null ? ' · ' + fmtSec(r.time_ms) : ''}</div></li>`
          )
          .join('')
      : '<li class="muted">Hali javoblar yo\'q</li>';
  }

  // ---------- Savollar ----------
  async function loadQuestions() {
    let d;
    try {
      [d] = await Promise.all([api('/api/admin/questions'), fetchCategories()]);
    } catch (e) { return; }
    questions = d.questions;
    maxVideoMb = d.max_video_mb;
    $('q-count').textContent = '(' + questions.length + ')';
    const list = $('question-list');
    if (!questions.length) {
      list.innerHTML = '<div class="sq"><p class="muted">Hali savol yo\'q. "+ Yangi savol" tugmasini bosing.</p></div>';
      return;
    }
    const firstNormal = questions.findIndex((x) => x.kind !== 'main');
    const catById = new Map(categories.map((c) => [c.id, c]));
    list.innerHTML = questions
      .map((q, i) => {
        const main = q.kind === 'main';
        const imgN = q.options.filter((o) => o.image).length;
        const video = main
          ? (imgN ? '🖼 ' + imgN + ' ta rasm' : '⚠️ Rasmlar qo\'yilmagan') + ' · ⏱ ' + fmtClock(q.time_limit)
          : q.videos.length
            ? '🎬 ' + q.videos.length + ' ta media · ⏱ ' + fmtClock(q.time_limit)
            : '⚠️ Video biriktirilmagan';
        const posSel = main
          ? `<span class="num">${i + 1}</span>`
          : `<select class="qi-pos" data-pos title="Savolni boshqa joyga ko'chirish">${questions
              .map((x, k) => (x.kind === 'main' ? '' : `<option value="${k}" ${k === i ? 'selected' : ''}>${k + 1}</option>`))
              .join('')}</select>`;
        return `<div class="qi${main ? ' qi-main' : ''}" data-id="${q.id}" ${main ? '' : 'draggable="true"'}>
          <div class="qi-order">
            ${main ? '' : `<button class="icon-btn" data-act="up" ${i === firstNormal ? 'disabled' : ''} title="Yuqoriga">↑</button>`}
            ${posSel}
            ${main ? '' : `<button class="icon-btn" data-act="down" ${i === questions.length - 1 ? 'disabled' : ''} title="Pastga">↓</button>`}
          </div>
          <div class="qi-body">
            ${main ? '<span class="tag-main">⭐ 1-savol — 10 yildan keyingi xodim (rasmli)</span>' : ''}
            <div class="qi-text">${esc(q.text)}</div>
            ${video ? `<div class="qi-video">${video}</div>` : ''}
            <div class="qi-opts">${q.options
              .map(
                (o, j) =>
                  `<span class="${o.is_correct ? 'ok' : ''}">${LETTERS[j] || j + 1}. ${esc(o.text)}${o.video ? ' 🎬' : ''}${
                    o.is_correct ? ' ✓' : ''
                  }${!main && o.category_id ? catTag(catById.get(o.category_id)) : ''}</span>`
              )
              .join('')}</div>
          </div>
          <div class="qi-actions">
            <button class="btn btn-ghost btn-sm" data-act="edit">✎ Tahrirlash</button>
            ${main
              ? '<button class="btn btn-ghost btn-sm" data-act="cats">🏷️ Toifalar</button>'
              : '<button class="btn btn-danger btn-sm" data-act="del">🗑 O\'chirish</button>'}
          </div>
        </div>`;
      })
      .join('');
  }

  $('question-list').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]');
    if (!b) return;
    const id = Number(b.closest('.qi').dataset.id);
    const idx = questions.findIndex((q) => q.id === id);
    const act = b.dataset.act;
    if (act === 'edit') return openEditor(questions[idx]);
    if (act === 'cats') return switchTab('categories');
    if (act === 'del') {
      if (!confirm('Savol, uning videolari va unga berilgan barcha javoblar o\'chiriladi. Davom etasizmi?')) return;
      try {
        await api('/api/admin/questions/' + id, { method: 'DELETE' });
        toast('Savol o\'chirildi');
        loadQuestions();
      } catch (err) { toast(err.message, true); }
      return;
    }
    if (act === 'up' || act === 'down') moveQuestion(idx, act === 'up' ? idx - 1 : idx + 1);
  });

  // Savolni istalgan joyga ko'chirish (1-savol doim birinchi)
  async function moveQuestion(from, to) {
    if (from === to || from < 0 || to < 0 || to >= questions.length) return;
    if (questions[to].kind === 'main' || questions[from].kind === 'main') return;
    const list = questions.slice();
    const [item] = list.splice(from, 1);
    list.splice(to, 0, item);
    questions = list;
    try {
      await api('/api/admin/questions/reorder', { method: 'POST', body: { ids: list.map((q) => q.id) } });
      toast('Savol ' + (to + 1) + '-o\'ringa ko\'chirildi');
    } catch (err) { toast(err.message, true); }
    loadQuestions();
  }
  $('question-list').addEventListener('change', (e) => {
    const sel = e.target.closest('[data-pos]');
    if (!sel) return;
    const id = Number(sel.closest('.qi').dataset.id);
    moveQuestion(questions.findIndex((q) => q.id === id), Number(sel.value));
  });
  // Kompyuterda sichqoncha bilan sudrab ko'chirish
  let dragId = null;
  $('question-list').addEventListener('dragstart', (e) => {
    const qi = e.target.closest && e.target.closest('.qi[draggable]');
    if (!qi) return;
    dragId = Number(qi.dataset.id);
    qi.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(dragId));
  });
  $('question-list').addEventListener('dragover', (e) => {
    if (dragId == null) return;
    const qi = e.target.closest('.qi');
    if (!qi || qi.classList.contains('qi-main')) return;
    e.preventDefault();
    document.querySelectorAll('.qi.drop-over').forEach((x) => x !== qi && x.classList.remove('drop-over'));
    qi.classList.add('drop-over');
  });
  $('question-list').addEventListener('drop', (e) => {
    const qi = e.target.closest('.qi');
    if (dragId == null || !qi) return;
    e.preventDefault();
    const from = questions.findIndex((q) => q.id === dragId);
    const to = questions.findIndex((q) => q.id === Number(qi.dataset.id));
    dragId = null;
    moveQuestion(from, to);
  });
  $('question-list').addEventListener('dragend', () => {
    dragId = null;
    document.querySelectorAll('.qi.dragging, .qi.drop-over').forEach((x) => x.classList.remove('dragging', 'drop-over'));
  });

  $('add-question').addEventListener('click', () => openEditor(null));

  // --- Video yuklash (har bir fayl alohida so'rov bilan) ---
  let pendingUploads = 0;
  function uploadVideo(file, onProgress) {
    return new Promise((resolve, reject) => {
      if (file.size > maxVideoMb * 1024 * 1024) return reject(new Error(`Video hajmi ${maxVideoMb} MB dan oshmasligi kerak.`));
      const fd = new FormData();
      fd.append('video', file);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/admin/upload');
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable && onProgress) onProgress(Math.round((ev.loaded / ev.total) * 100)); };
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
        if (xhr.status === 401) { showLogin(); return reject(new Error('Kirish talab qilinadi')); }
        if (xhr.status === 413) return reject(new Error('Video juda katta (server chegarasi).'));
        if (xhr.status >= 400) return reject(new Error(data.error || 'Yuklashda xatolik'));
        resolve(data);
      };
      xhr.onerror = () => reject(new Error('Tarmoq xatosi. Qayta urinib ko\'ring.'));
      xhr.send(fd);
    });
  }
  function trackUpload(delta) {
    pendingUploads += delta;
    const save = $('q-save');
    if (save) {
      save.disabled = pendingUploads > 0;
      save.textContent = pendingUploads > 0 ? 'Video yuklanmoqda...' : 'Saqlash';
    }
  }

  // --- Savol videolari ro'yxati ---
  let edVideos = [];
  function renderEdVideos() {
    const box = $('ed-videos');
    if (!box) return;
    if (!edVideos.length) {
      box.innerHTML = '<p class="muted small ved-empty">Hali video qo\'shilmagan</p>';
      document.querySelectorAll('#opt-rows .opt-row').forEach(paintOptionVideo);
      return;
    }
    setTimeout(() => document.querySelectorAll('#opt-rows .opt-row').forEach(paintOptionVideo), 0);
    box.innerHTML = edVideos
      .map((v, i) => {
        let body;
        if (v.uploading) {
          body = `<div class="ved-name">${esc(v.name)}</div><div class="upload-progress"><i style="width:${v.progress || 0}%"></i></div><small class="muted">Yuklanmoqda... ${v.progress || 0}%</small>`;
        } else if (v.file && v.kind === 'image') {
          body = `<img class="ved-img" src="${esc(v.src)}" alt="" />`;
        } else {
          const media = v.file
            ? `<video src="${esc(v.src)}#t=1" controls preload="metadata" playsinline></video>`
            : `<div class="ved-url">🔗 <a href="${esc(v.url)}" target="_blank" rel="noopener">${esc(v.url)}</a></div>`;
          const cover = v.coverUploading
            ? '<span class="vchip">⏳ Muqova yuklanmoqda...</span>'
            : v.cover
              ? `<span class="cover-chip"><img src="${esc(v.cover)}" alt="" /> Muqova rasmi
                   <button type="button" class="vchip-x" data-vact="uncover" title="Muqovani olib tashlash">✕</button></span>`
              : `<span class="muted small">Muqova: videodan kadr avtomatik olinadi</span>`;
          body = `${media}<div class="cover-line">${cover}
            <button type="button" class="btn btn-ghost btn-sm" data-vact="cover">🖼 ${v.cover ? 'Muqovani almashtirish' : 'Muqova rasmi qo\'yish'}</button></div>`;
        }
        return `<div class="ved" data-i="${i}">
          <span class="vnum">${i + 1}-${v.kind === 'image' ? 'rasm' : 'video'}</span>
          <div class="ved-body">${body}</div>
          <div class="ved-actions">
            <button type="button" class="icon-btn" data-vact="up" ${i === 0 ? 'disabled' : ''} title="Yuqoriga">↑</button>
            <button type="button" class="icon-btn" data-vact="down" ${i === edVideos.length - 1 ? 'disabled' : ''} title="Pastga">↓</button>
            <button type="button" class="icon-btn" data-vact="del" title="O'chirish">✕</button>
          </div>
        </div>`;
      })
      .join('');
  }

  async function addQuestionFiles(files) {
    for (const file of files) {
      const item = { uploading: true, name: file.name, progress: 0 };
      edVideos.push(item);
      renderEdVideos();
      trackUpload(1);
      uploadVideo(file, (p) => {
        item.progress = p;
        const el = document.querySelector(`.ved[data-i="${edVideos.indexOf(item)}"]`);
        if (el) {
          const bar = el.querySelector('.upload-progress i');
          const lbl = el.querySelector('small');
          if (bar) bar.style.width = p + '%';
          if (lbl) lbl.textContent = 'Yuklanmoqda... ' + p + '%';
        }
      })
        .then((r) => {
          item.uploading = false;
          item.file = r.file;
          item.src = r.src;
          item.kind = r.kind || 'video';
          item.name = (r.name || item.name || '').replace(/\.[a-z0-9]{2,4}$/i, '');
          renderEdVideos();
          document.querySelectorAll('#opt-rows .opt-row').forEach(paintOptionVideo);
        })
        .catch((err) => {
          const i = edVideos.indexOf(item);
          if (i > -1) edVideos.splice(i, 1);
          toast(file.name + ': ' + err.message, true);
        })
        .finally(() => {
          trackUpload(-1);
          renderEdVideos();
        });
    }
  }

  // --- Variant qatorlari ---
  function optionRow(o) {
    return `<div class="opt-row" data-video="${o && o.video_file ? esc(o.video_file) : ''}" data-src="${o && o.video ? esc(o.video) : ''}" data-name="${o && o.video_name ? esc(o.video_name) : ''}">
      <span class="ltr"></span>
      <div class="o-main">
        <div class="o-line">
          <input class="o-text" maxlength="500" placeholder="Variant matni" value="${o ? esc(o.text) : ''}" data-id="${o && o.id ? o.id : ''}" />
          <select class="o-cat" title="Variant qaysi toifaga tegishli">
            <option value="">— toifasiz —</option>
            ${categories
              .map((c) => `<option value="${c.id}" ${o && o.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`)
              .join('')}
          </select>
        </div>
        <div class="o-vstate"></div>
      </div>
      <button type="button" class="icon-btn o-vid" title="Variantga video biriktirish">🎬</button>
      <button type="button" class="icon-btn o-del" title="Variantni o'chirish">✕</button>
    </div>`;
  }

  function paintOptionVideo(row) {
    const st = row.querySelector('.o-vstate');
    const btn = row.querySelector('.o-vid');
    if (row.dataset.uploading) {
      st.innerHTML = `<span class="vchip">⏳ Yuklanmoqda... ${row.dataset.uploading}%</span>`;
    } else if (row.dataset.video) {
      const idx = edVideos.findIndex((v) => v.file === row.dataset.video);
      const label = (idx > -1 ? idx + 1 + '-video' : 'Video') + (row.dataset.name ? ' · ' + row.dataset.name : '');
      st.innerHTML = `<span class="vchip on">🎬 ${esc(label)} · <a href="${esc(row.dataset.src)}" target="_blank" rel="noopener">ko'rish</a>
        <button type="button" class="vchip-x" title="Videoni olib tashlash">✕</button></span>`;
    } else {
      st.innerHTML = '';
    }
    btn.classList.toggle('active', !!row.dataset.video);
    btn.title = row.dataset.video ? 'Videoni almashtirish' : 'Variantga video biriktirish';
  }

  function relabel() {
    document.querySelectorAll('#opt-rows .opt-row').forEach((r, i) => {
      r.querySelector('.ltr').textContent = LETTERS[i] || i + 1;
    });
  }

  let mainImgs = [];
  function renderMainImgs() {
    const box = $('main-imgs');
    if (!box) return;
    const catById = new Map(categories.map((c) => [c.id, c]));
    box.innerHTML = mainImgs
      .map((it, i) => `<div class="mi">
        <div class="mi-img">${it.uploading ? '<span>⏳ Yuklanmoqda...</span>' : it.src ? `<img src="${esc(it.src)}" alt="" />` : '<span>Rasm yo\'q</span>'}</div>
        <div class="mi-cat">${catTag(catById.get(it.cat))}</div>
        <div class="mi-act">
          <button type="button" class="btn btn-ghost btn-sm" data-mi="${i}" data-act="up">🖼 ${it.src ? 'Almashtirish' : 'Rasm yuklash'}</button>
          ${it.src ? `<button type="button" class="icon-btn" data-mi="${i}" data-act="clear" title="Olib tashlash">✕</button>` : ''}
        </div></div>`)
      .join('');
  }

  function openEditor(q) {
    editorOpen = true;
    pendingUploads = 0;
    edVideos = q
      ? q.videos.map((v) =>
          v.type === 'file'
            ? { file: v.file, src: v.src, name: v.name, kind: v.kind, cover: v.cover, cover_file: v.cover_file }
            : { url: v.src, name: v.name, kind: 'video', cover: v.cover, cover_file: v.cover_file }
        )
      : [];
    const isMain = !!(q && q.kind === 'main');
    const opts = q ? q.options : categories.length ? categories.map(() => null) : [null, null, null, null];
    const optionsBlock = isMain
      ? `<div class="field" style="margin-top:14px"><span>Variantlar — har bir toifaga rasm qo'ying</span></div>
         <div class="main-imgs" id="main-imgs"></div>
         <p class="muted small">Xodimga toifa nomi ko'rinmaydi: rasmlar aralash tartibda, tagida <b>1-xodim, 2-xodim, 3-xodim</b>
           deb chiqadi. Toifa nomi va natija matni <b>🏷️ Toifalar</b> bo'limida tahrirlanadi.</p>`
      : `<div class="field" style="margin-top:14px"><span>Variantlar — har birini toifaga biriktiring, 🎬 bilan video biriktiring</span></div>
        <div class="opt-rows" id="opt-rows">${opts.map(optionRow).join('')}</div>
        <div class="ed-video-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="add-opt">+ Variant qo'shish</button>
          <button type="button" class="btn btn-ghost btn-sm" id="opts-from-videos">🎬 Har bir videoga variant yaratish</button>
        </div>
        <p class="muted small">Toifa — natija hisobi uchun (masalan, 1-video → Lider). To'g'ri yoki xato javob yo'q — xulosa toifalar bo'yicha chiqariladi.</p>`;
    openModal(`
      <h3>${isMain ? 'Asosiy savolni tahrirlash' : q ? 'Savolni tahrirlash' : 'Yangi savol'}</h3>
      <form id="q-form">
        <label class="field"><span>Savol matni</span>
          <textarea id="q-text" maxlength="1000" required placeholder="Savolni yozing...">${q ? esc(q.text) : ''}</textarea></label>

        <label class="field time-field"><span>Javob berish vaqti (soniya)</span>
          <input type="number" id="q-time" min="5" step="1" value="${q && q.time_limit ? q.time_limit : 2000}" />
          <small class="muted" id="q-time-hint"></small></label>
        <div class="field"><span>Media — video yoki rasm (xodimga bitta ekranda galereya bo'lib ko'rinadi, bosganda kattalashadi)</span></div>
        <div id="ed-videos" class="ed-videos"></div>
        <div class="ed-video-actions">
          <label class="btn btn-ghost btn-sm file-btn">+ Video / rasm yuklash<input type="file" id="ed-file" accept="video/*,image/*" multiple /></label>
          <button type="button" class="btn btn-ghost btn-sm" id="ed-add-url">+ YouTube / havola</button>
        </div>
        <div class="url-line" id="url-line" hidden>
          <input type="url" id="ed-url" placeholder="https://youtu.be/... yoki https://.../video.mp4" />
          <button type="button" class="btn btn-primary btn-sm" id="ed-url-ok">Qo'shish</button>
        </div>
        <p class="muted small">Bir vaqtda bir nechta video yoki rasm tanlash mumkin (maks. ${maxVideoMb} MB har biri).</p>

        ${optionsBlock}

        <p class="error" id="q-error"></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Bekor qilish</button>
          <button type="submit" class="btn btn-primary" id="q-save">Saqlash</button>
        </div>
      </form>`);
    relabel();
    renderEdVideos();
    document.querySelectorAll('#opt-rows .opt-row').forEach(paintOptionVideo);

    $('ed-file').addEventListener('change', (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      addQuestionFiles(files);
    });
    $('ed-add-url').addEventListener('click', () => {
      $('url-line').hidden = false;
      $('ed-url').focus();
    });
    const addUrl = () => {
      const u = $('ed-url').value.trim();
      if (!/^https?:\/\//i.test(u)) return toast('Havola http:// yoki https:// bilan boshlanishi kerak', true);
      edVideos.push({ url: u });
      $('ed-url').value = '';
      $('url-line').hidden = true;
      renderEdVideos();
    };
    $('ed-url-ok').addEventListener('click', addUrl);
    $('ed-url').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addUrl(); } });

    $('ed-videos').addEventListener('click', (e) => {
      const b = e.target.closest('[data-vact]');
      if (!b) return;
      const i = Number(b.closest('.ved').dataset.i);
      const act = b.dataset.vact;
      if (act === 'uncover') {
        edVideos[i].cover = null;
        edVideos[i].cover_file = null;
        return renderEdVideos();
      }
      if (act === 'cover') {
        const v = edVideos[i];
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.addEventListener('change', () => {
          const file = input.files[0];
          if (!file) return;
          v.coverUploading = true;
          renderEdVideos();
          trackUpload(1);
          uploadVideo(file)
            .then((r) => {
              if (r.kind !== 'image') throw new Error('Muqova uchun rasm tanlang');
              v.cover = r.src;
              v.cover_file = r.file;
            })
            .catch((err) => toast(err.message, true))
            .finally(() => {
              v.coverUploading = false;
              trackUpload(-1);
              renderEdVideos();
            });
        });
        return input.click();
      }
      if (act === 'del') {
        if (edVideos[i].uploading) return toast('Video yuklanib bo\'lishini kuting', true);
        edVideos.splice(i, 1);
      } else {
        const j = act === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= edVideos.length) return;
        [edVideos[i], edVideos[j]] = [edVideos[j], edVideos[i]];
        // "2-video" kabi variantlar o'z videosiga bog'liq qolsin
        document.querySelectorAll('#opt-rows .o-text').forEach((inp) => {
          const m = inp.value.trim().match(/^(\d+)\s*-\s*(video|rasm)$/i);
          if (!m) return;
          const n = Number(m[1]) - 1;
          if (n === i) inp.value = j + 1 + '-' + m[2].toLowerCase();
          else if (n === j) inp.value = i + 1 + '-' + m[2].toLowerCase();
        });
      }
      renderEdVideos();
    });

    // Video nomini tahrirlash
    $('ed-videos').addEventListener('input', (e) => {
      const inp = e.target.closest('.ved-title');
      if (!inp) return;
      const v = edVideos[Number(inp.dataset.i)];
      if (v) v.name = inp.value;
      document.querySelectorAll('#opt-rows .opt-row').forEach((r) => {
        if (v && v.file && r.dataset.video === v.file) r.dataset.name = inp.value;
      });
    });

    if (!isMain) {
    // Har bir yuklangan videoga alohida variant (video biriktirilgan holda)
    $('opts-from-videos').addEventListener('click', () => {
      const ready = edVideos.filter((v) => v.file && !v.uploading);
      if (!ready.length) return toast('Avval tepada videolarni yuklang', true);
      const rows = () => [...document.querySelectorAll('#opt-rows .opt-row')];
      let added = 0;
      ready.forEach((v, k) => {
        if (rows().some((r) => r.dataset.video === v.file)) return;
        let row = rows().find((r) => !r.dataset.video && !r.querySelector('.o-text').value.trim());
        if (!row) {
          $('opt-rows').insertAdjacentHTML('beforeend', optionRow(null));
          row = rows()[rows().length - 1];
        }
        row.dataset.video = v.file;
        row.dataset.src = v.src;
        row.dataset.name = v.name || '';
        row.querySelector('.o-text').value = v.name || edVideos.indexOf(v) + 1 + '-video';
        added++;
      });
      // bo'sh qolgan ortiqcha qatorlarni olib tashlash (kamida 2 ta qoladi)
      rows()
        .filter((r) => !r.dataset.video && !r.querySelector('.o-text').value.trim())
        .forEach((r) => { if (rows().length > 2) r.remove(); });
      relabel();
      rows().forEach(paintOptionVideo);
      toast(added ? added + ' ta variant yaratildi. Endi har biriga toifa tanlang.' : 'Barcha videolar allaqachon variantlarga biriktirilgan');
    });

    $('add-opt').addEventListener('click', () => {
      $('opt-rows').insertAdjacentHTML('beforeend', optionRow(null));
      relabel();
      const rows = document.querySelectorAll('#opt-rows .opt-row');
      paintOptionVideo(rows[rows.length - 1]);
      rows[rows.length - 1].querySelector('.o-text').focus();
    });

    $('opt-rows').addEventListener('click', (e) => {
      const row = e.target.closest('.opt-row');
      if (!row) return;
      if (e.target.closest('.o-del')) {
        if (row.dataset.uploading) return toast('Video yuklanib bo\'lishini kuting', true);
        if (document.querySelectorAll('#opt-rows .opt-row').length <= 2) return toast('Kamida 2 ta variant bo\'lishi kerak', true);
        row.remove();
        relabel();
        return;
      }
      if (e.target.closest('.vchip-x')) {
        row.dataset.video = '';
        row.dataset.src = '';
        row.dataset.name = '';
        paintOptionVideo(row);
        return;
      }
      const pick = e.target.closest('[data-pick]');
      if (pick) {
        const val = pick.dataset.pick;
        closePickers();
        if (val === 'upload') return uploadOptionVideo(row);
        if (val === 'none') {
          row.dataset.video = '';
          row.dataset.src = '';
          row.dataset.name = '';
        } else {
          const v = edVideos[Number(val)];
          if (!v || !v.file) return;
          row.dataset.video = v.file;
          row.dataset.src = v.src;
          row.dataset.name = v.name || '';
        }
        paintOptionVideo(row);
        return;
      }
      if (e.target.closest('.o-vid')) {
        if (row.dataset.uploading) return;
        const wasOpen = row.querySelector('.vpicker');
        closePickers();
        if (!wasOpen) openPicker(row);
      }
    });

    // Variantga video tanlash menyusi: tepada yuklangan videolar + yangi yuklash
    function closePickers() {
      document.querySelectorAll('#opt-rows .vpicker').forEach((p) => p.remove());
    }
    function openPicker(row) {
      const ready = edVideos.map((v, i) => ({ v, i })).filter((x) => x.v.file && !x.v.uploading && x.v.kind !== 'image');
      const items = ready.length
        ? ready
            .map(
              ({ v, i }) =>
                `<button type="button" data-pick="${i}" class="${v.file === row.dataset.video ? 'cur' : ''}">
                  <b>🎬 ${i + 1}-video</b><span>${esc(v.name || 'nomsiz video')}</span></button>`
            )
            .join('')
        : '<p class="muted small">Tepada hali video yuklanmagan. Avval "+ Video yuklash" bilan yuklang yoki pastdan yangi fayl tanlang.</p>';
      row.insertAdjacentHTML(
        'beforeend',
        `<div class="vpicker">
          <div class="vpicker-title">Variantga qaysi video biriktirilsin?</div>
          ${items}
          <button type="button" data-pick="upload" class="vpicker-up">⬆ Kompyuterdan boshqa video yuklash</button>
          ${row.dataset.video ? '<button type="button" data-pick="none" class="vpicker-del">✕ Videoni olib tashlash</button>' : ''}
        </div>`
      );
    }
    function uploadOptionVideo(row) {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'video/*';
      input.addEventListener('change', () => {
        const file = input.files[0];
        if (!file) return;
        row.dataset.uploading = '0';
        paintOptionVideo(row);
        trackUpload(1);
        uploadVideo(file, (p) => {
          row.dataset.uploading = String(p);
          paintOptionVideo(row);
        })
          .then((r) => {
            row.dataset.video = r.file;
            row.dataset.src = r.src;
            row.dataset.name = r.name || file.name;
          })
          .catch((err) => toast(err.message, true))
          .finally(() => {
            delete row.dataset.uploading;
            trackUpload(-1);
            paintOptionVideo(row);
          });
      });
      input.click();
    }
    } // !isMain

    if (isMain) {
      mainImgs = q.options.map((o) => ({ id: o.id, cat: o.category_id, file: o.image ? o.video_file : null, src: o.image }));
      renderMainImgs();
      $('main-imgs').addEventListener('click', (e) => {
        const b = e.target.closest('[data-mi]');
        if (!b) return;
        const it = mainImgs[Number(b.dataset.mi)];
        if (b.dataset.act === 'clear') {
          it.file = null;
          it.src = null;
          return renderMainImgs();
        }
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.addEventListener('change', () => {
          const file = input.files[0];
          if (!file) return;
          it.uploading = true;
          renderMainImgs();
          trackUpload(1);
          uploadVideo(file)
            .then((r) => {
              if (r.kind !== 'image') throw new Error('Rasm fayl tanlang');
              it.file = r.file;
              it.src = r.src;
            })
            .catch((err) => toast(err.message, true))
            .finally(() => {
              it.uploading = false;
              trackUpload(-1);
              renderMainImgs();
            });
        });
        input.click();
      });
    }
    const timeHint = () => { $('q-time-hint').textContent = '= ' + fmtClock(Number($('q-time').value) || 0) + ' (daqiqa:soniya)'; };
    $('q-time').addEventListener('input', timeHint);
    timeHint();
    $('q-form').addEventListener('submit', (e) => {
      e.preventDefault();
      saveQuestion(q);
    });
    setTimeout(() => $('q-text').focus(), 50);
  }

  async function saveQuestion(q) {
    const err = $('q-error');
    err.textContent = '';
    if (pendingUploads > 0) return (err.textContent = 'Videolar yuklanib bo\'lishini kuting.');
    const text = $('q-text').value.trim();
    const options = [...document.querySelectorAll('#opt-rows .opt-row')]
      .map((r) => ({
        id: r.querySelector('.o-text').dataset.id || null,
        text: r.querySelector('.o-text').value.trim(),
        category_id: Number(r.querySelector('.o-cat').value) || null,
        video: r.dataset.video || null,
        video_name: r.dataset.name || null,
      }))
      .filter((o) => o.text);
    if (!text) return (err.textContent = 'Savol matnini kiriting.');
    const isMain = !!(q && q.kind === 'main');
    if (!isMain && options.length < 2) return (err.textContent = 'Kamida 2 ta variant kiriting.');
    const videos = edVideos.map((v) =>
      v.file
        ? { file: v.file, name: v.name || null, cover: v.cover_file || null }
        : { url: v.url, name: v.name || null, cover: v.cover_file || null }
    );
    const time_limit = Number($('q-time').value) || 2000;

    const save = $('q-save');
    save.disabled = true;
    try {
      await api(q ? '/api/admin/questions/' + q.id : '/api/admin/questions', {
        method: q ? 'PUT' : 'POST',
        body: { text, videos, options, time_limit, option_images: isMain ? mainImgs.map((m) => ({ id: m.id, file: m.file })) : undefined },
      });
      closeModal();
      toast('Savol saqlandi ✓');
      loadQuestions();
    } catch (e) {
      err.textContent = e.message;
      save.disabled = false;
    }
  }

  // ---------- Ishtirokchilar ----------
  async function loadParticipants() {
    let d;
    try { d = await api('/api/admin/participants'); } catch (e) { return; }
    participants = d.participants;
    const done = participants.filter((p) => p.completed).length;
    $('p-cards').innerHTML =
      card('Jami ishtirokchilar', participants.length, true, 'all') +
      card('Yakunlaganlar', done, false, 'done') +
      card('Jarayonda', participants.length - done, false, 'progress') +
      card('Yulduzchalilar ⭐', participants.filter((p) => p.starred).length, false, 'starred') +
      card('G\'oliblar 🎁', participants.filter((p) => p.won_at).length, false, 'won');
    renderParticipants();
  }

  function renderParticipants() {
    const q = $('p-search').value.trim().toLowerCase();
    const f = $('p-filter').value;
    const list = participants.filter((p) => {
      if (q && !p.full_name.toLowerCase().includes(q)) return false;
      if (f === 'done' && !p.completed) return false;
      if (f === 'progress' && p.completed) return false;
      if (f === 'starred' && !p.starred) return false;
      if (f === 'won' && !p.won_at) return false;
      return true;
    });
    $('p-empty').hidden = list.length > 0;
    $('p-table').querySelector('tbody').innerHTML = list
      .map((p) => {
        const pct = p.total ? Math.round((p.answered / p.total) * 100) : 0;
        return `<tr data-id="${p.id}">
          <td class="c-star"><button class="star-btn${p.starred ? ' on' : ''}" data-star title="${p.starred ? 'Yulduzchani olib tashlash' : 'Yulduzcha qo\'yish'}">⭐</button></td>
          <td>${p.id}</td>
          <td><b>${esc(p.full_name)}</b>${p.won_at ? '<span class="badge won">🎁 G\'olib</span>' : ''}${p.result ? catTag(p.result) : ''}</td>
          <td><div class="prog"><div class="bar"><i style="width:${pct}%"></i></div><span>${p.answered}/${p.total}</span></div></td>
          <td class="c-pts"><b>${fmtPts(p.points)}</b></td>
          <td>${p.completed ? '<span class="badge done">Yakunladi</span>' : `<span class="badge prog">${p.answered} ta javob</span>`}</td>
          <td class="hide-sm muted">${esc(fmtTime(p.created_at))}</td>
        </tr>`;
      })
      .join('');
  }

  $('p-search').addEventListener('input', renderParticipants);
  $('p-filter').addEventListener('change', () => {
    renderParticipants();
    document.querySelectorAll('#p-cards .card[data-go]').forEach((c) => c.classList.toggle('on', c.dataset.go === $('p-filter').value));
  });

  $('p-table').addEventListener('click', async (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (!tr) return;
    const id = Number(tr.dataset.id);
    if (e.target.closest('[data-star]')) {
      const p = participants.find((x) => x.id === id);
      try {
        await api('/api/admin/participants/' + id, { method: 'PATCH', body: { starred: !p.starred } });
        p.starred = !p.starred;
        renderParticipants();
      } catch (err) { toast(err.message, true); }
      return;
    }
    openParticipant(id);
  });

  async function openParticipant(id) {
    let d;
    try {
      [d] = await Promise.all([api('/api/admin/participants/' + id), fetchCategories()]);
    } catch (e) { return toast(e.message, true); }
    const p = d.participant;
    const r = d.result;
    const resBox = r
      ? `<div class="pd-result" style="--c:${esc(r.category.color)}">
          <div class="muted small">Natija${p.completed ? '' : ' (hozircha)'}${r.self ? ' · o\'zini ko\'rgan toifa: <b>' + esc(r.self.name) + '</b>' + (r.match ? ' ✔ mos' : ' ✖ mos emas') : ''}</div>
          <div class="pd-res-name">${esc(r.category.name)}</div>
          <div class="pd-res-counts">${r.counts.map((c) => `${catTag(c)} <b>${c.count}</b> <small class="muted">${c.pct}%</small>`).join(' &nbsp; ')}</div>
          <p class="pd-res-text">${esc(r.text)}</p>
        </div>`
      : '';
    const qs = d.questions
      .map((q) => {
        const cls = !q.answered ? '' : !q.has_correct ? 'ok' : q.correct ? 'ok' : 'bad';
        const opts = q.options
          .map((o, i) => {
            const c = [o.chosen ? 'chosen' : '', o.is_correct ? 'correct' : ''].join(' ');
            const note = !q.has_correct
              ? o.chosen ? '✔ tanladi' : ''
              : o.chosen && o.is_correct ? '✅ tanladi' : o.chosen ? '❌ tanladi' : o.is_correct ? '✓ to\'g\'ri javob' : '';
            const cat = o.category_id ? categories.find((x) => x.id === o.category_id) : null;
            return `<div class="${c}">${LETTERS[i] || i + 1}. ${esc(o.text)}${catTag(cat)}${note ? `<small>${note}</small>` : ''}</div>`;
          })
          .join('');
        const dt = q.detail;
        const score = dt
          ? dt.timed_out
            ? dt.option_ids.length
              ? `<div class="pd-score late">⏱ Vaqt tugagach javob berdi · tezlik +0 · javob +${fmtPts(dt.cat_points)} = <b>${fmtPts(dt.points)} ball</b></div>`
              : `<div class="pd-score late">⏱ Vaqt tugadi · 0 ball</div>`
            : `<div class="pd-score">⚡ ${fmtSec(dt.time_ms)} / ${fmtClock(q.time_limit)} · tezlik +${fmtPts(dt.time_points)} · javob +${fmtPts(dt.cat_points)} = <b>${fmtPts(dt.points)} ball</b></div>`
          : '';
        return `<div class="pd-q ${cls}"><div class="qt">${q.number}. ${esc(q.text)} ${
          !q.answered ? '<span class="badge prog">Javob berilmagan</span>' : !q.has_correct ? '' : q.correct ? '✅' : '❌'
        }</div>${score}<div class="pd-opts">${opts}</div></div>`;
      })
      .join('');
    openModal(`
      <div class="pd-head">
        <div>
          <h3>${esc(p.full_name)} ${p.won_at ? '<span class="badge won">🎁 G\'olib</span>' : ''}</h3>
          <div class="muted small">Javoblar: ${p.answered}/${p.total} · ${p.completed ? 'Yakunladi' : 'Jarayonda'} · o'rtacha vaqt: ${fmtSec(p.avg_time_ms)}</div>
          <div class="pd-total">⭐ ${fmtPts(p.points)} ball</div>
        </div>
        <button class="btn ${p.starred ? 'btn-primary' : 'btn-ghost'} btn-sm" id="pd-star">${p.starred ? '⭐ Yulduzchali' : '☆ Yulduzcha qo\'yish'}</button>
      </div>
      ${resBox}
      ${qs || '<p class="muted">Savollar yo\'q</p>'}
      <div class="modal-actions">
        ${p.won_at ? '<button class="btn btn-ghost btn-sm" id="pd-unwin">↩ G\'oliblikni bekor qilish</button>' : ''}
        <button class="btn btn-danger btn-sm" id="pd-del">🗑 Ishtirokchini o'chirish</button>
      </div>`);
    $('pd-star').addEventListener('click', async () => {
      await api('/api/admin/participants/' + id, { method: 'PATCH', body: { starred: !p.starred } }).catch((e) => toast(e.message, true));
      openParticipant(id);
      loadParticipants();
    });
    if ($('pd-unwin'))
      $('pd-unwin').addEventListener('click', async () => {
        await api('/api/admin/participants/' + id, { method: 'PATCH', body: { won: false } }).catch((e) => toast(e.message, true));
        openParticipant(id);
        loadParticipants();
      });
    $('pd-del').addEventListener('click', async () => {
      if (!confirm(p.full_name + ' va uning barcha javoblari o\'chiriladi. Davom etasizmi?')) return;
      try {
        await api('/api/admin/participants/' + id, { method: 'DELETE' });
        closeModal();
        toast('Ishtirokchi o\'chirildi');
        loadParticipants();
      } catch (e) { toast(e.message, true); }
    });
  }

  // ---------- Sovg'ali o'yin ----------
  let prizeData = null;
  const clock = (ms) =>
    ms ? new Date(ms).toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—';
  async function loadPrizeTab() {
    try { prizeData = await api('/api/admin/prize'); } catch (e) { return; }
    renderPrize();
  }
  function renderPrize() {
    const d = prizeData;
    if (!d) return;
    const t = d.totals;
    $('pz-cards').innerHTML =
      card('Qatnashdi', t.started, true) +
      card('Yakunladi', t.done, false) +
      card('Jarayonda', t.in_progress, false) +
      card('Hammasi to\'g\'ri 🏆', t.perfect, false) +
      card('Savollar', t.questions, false);

    // Guruhlar: N ta to'g'ri — tugatgan vaqti bo'yicha (ertaroq — yuqorida)
    $('pz-groups').innerHTML = d.questions.length
      ? d.groups
          .filter((g) => g.correct > 0 || g.people.length)
          .map(
            (g) => `<div class="pz-group${g.correct === d.questions.length ? ' top' : ''}">
              <div class="pz-group-h"><b>${g.correct === d.questions.length ? '🏆 ' : ''}${g.correct} ta to'g'ri</b><span>${g.people.length} kishi</span></div>
              ${g.people.length
                ? `<ol class="pz-list">${g.people
                    .map((p, i) => `<li data-pid="${p.id}"><span class="pz-rank">${i + 1}</span><span class="pz-name">${esc(p.name)}</span><span class="pz-time" title="Shu guruhga yetgan vaqt (oxirgi to'g'ri javob)">🕒 ${clock(p.at_ms)}${p.done ? "" : " <small class=\"muted\">javob bermoqda…</small>"}</span></li>`)
                    .join('')}</ol>`
                : '<p class="muted small pz-empty">Hali yo\'q</p>'}
            </div>`
          )
          .join('')
      : '';

    // Jonli jadval: kim nimani belgiladi
    const head = `<thead><tr><th>Xodim</th>${d.questions.map((q) => `<th title="${esc(q.text)}">${q.number}-savol</th>`).join('')}<th>To'g'ri</th><th>Vaqt</th></tr></thead>`;
    const body = d.rows
      .map(
        (r) => `<tr data-pid="${r.id}"><td class="pz-n"><b>${esc(r.name)}</b>${r.done ? '' : ' <span class="badge prog">jarayonda</span>'}</td>${r.cells
          .map((c) =>
            c
              ? `<td><span class="pz-cell ${c.correct ? 'ok' : 'bad'}" title="${clock(c.at_ms)}">${c.correct ? '✅' : '❌'} ${esc(c.text)}</span></td>`
              : '<td><span class="pz-cell wait">…</span></td>'
          )
          .join('')}<td class="pz-c"><b>${r.correct}/${d.questions.length}</b></td><td class="pz-t">${clock(r.done_ms || r.last_ms)}</td></tr>`
      )
      .join('');
    $('pz-table').innerHTML = head + '<tbody>' + body + '</tbody>';
    $('pz-empty').hidden = d.rows.length > 0;

    // Savollar ro'yxati
    $('pz-qlist').innerHTML = d.questions.length
      ? d.questions
          .map(
            (q) => `<div class="qi" data-pq="${q.id}"><div class="qi-order"><span class="num">${q.number}</span></div>
              <div class="qi-body"><div class="qi-text">${esc(q.text)}</div>
              <div class="qi-opts">${q.options.map((o, i) => `<span class="${o.is_correct ? 'ok' : ''}">${LETTERS[i] || i + 1}. ${esc(o.text)}${o.is_correct ? ' ✓' : ''}</span>`).join('')}</div></div>
              <div class="qi-actions"><button class="btn btn-ghost btn-sm" data-pact="edit">✎ Tahrirlash</button>
              <button class="btn btn-danger btn-sm" data-pact="del">🗑 O'chirish</button></div></div>`
          )
          .join('')
      : '<div class="sq"><p class="muted">Hali savol yo\'q. "+ Savol qo\'shish" tugmasini bosing.</p></div>';
  }

  function prizeOptRow(o, i) {
    return `<div class="pz-opt">
      <label class="pz-radio" title="To'g'ri javob"><input type="radio" name="pz-correct" value="${i}" ${o && o.is_correct ? 'checked' : ''} /></label>
      <input class="pz-otext" data-id="${o && o.id ? o.id : ''}" maxlength="500" placeholder="Variant" value="${o ? esc(o.text) : ''}" />
      <button type="button" class="icon-btn" data-pdel title="O'chirish">✕</button></div>`;
  }
  function openPrizeEditor(q) {
    const opts = q ? q.options : [{ is_correct: true }, null, null];
    openModal(`
      <h3>${q ? 'Sovg\'ali o\'yin savolini tahrirlash' : 'Sovg\'ali o\'yin — yangi savol'}</h3>
      <form id="pz-form">
        <label class="field"><span>Savol matni</span><textarea id="pz-qtext" maxlength="1000" required>${q ? esc(q.text) : ''}</textarea></label>
        <div class="field"><span>Variantlar — to'g'ri javob yonidagi doirachani belgilang (yashil bo'ladi). Xodimga aralash tartibda chiqadi</span></div>
        <div id="pz-opts">${opts.map(prizeOptRow).join('')}</div>
        <button type="button" class="btn btn-ghost btn-sm" id="pz-addopt">+ Variant qo'shish</button>
        <p class="form-error" id="pz-ferr"></p>
        <div class="modal-actions"><button type="submit" class="btn btn-primary" id="pz-save">Saqlash</button></div>
      </form>`);
    const renum = () => document.querySelectorAll('#pz-opts .pz-opt input[type=radio]').forEach((r, i) => { r.value = i; });
    $('pz-addopt').addEventListener('click', () => {
      $('pz-opts').insertAdjacentHTML('beforeend', prizeOptRow(null, 0));
      renum();
    });
    $('pz-opts').addEventListener('click', (e) => {
      if (!e.target.closest('[data-pdel]')) return;
      if (document.querySelectorAll('#pz-opts .pz-opt').length <= 2) return toast('Kamida 2 ta variant kerak', true);
      e.target.closest('.pz-opt').remove();
      renum();
    });
    $('pz-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const rows = [...document.querySelectorAll('#pz-opts .pz-opt')];
      const options = rows
        .map((r) => ({
          id: Number(r.querySelector('.pz-otext').dataset.id) || null,
          text: r.querySelector('.pz-otext').value.trim(),
          is_correct: r.querySelector('input[type=radio]').checked,
        }))
        .filter((o) => o.text);
      const text = $('pz-qtext').value.trim();
      if (!text) return ($('pz-ferr').textContent = 'Savol matnini kiriting.');
      if (options.length < 2) return ($('pz-ferr').textContent = 'Kamida 2 ta variant kiriting.');
      if (!options.some((o) => o.is_correct)) return ($('pz-ferr').textContent = 'To\'g\'ri javobni belgilang.');
      $('pz-save').disabled = true;
      try {
        await api(q ? '/api/admin/prize/questions/' + q.id : '/api/admin/prize/questions', { method: q ? 'PUT' : 'POST', body: { text, options } });
        closeModal();
        toast('Saqlandi ✓');
        loadPrizeTab();
      } catch (err) {
        $('pz-ferr').textContent = err.message;
        $('pz-save').disabled = false;
      }
    });
  }
  $('pz-add').addEventListener('click', () => openPrizeEditor(null));
  $('pz-qlist').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pact]');
    if (!b) return;
    const id = Number(b.closest('[data-pq]').dataset.pq);
    const q = prizeData.questions.find((x) => x.id === id);
    if (b.dataset.pact === 'edit') return openPrizeEditor(q);
    if (!confirm('Savol va unga berilgan javoblar o\'chiriladi. Davom etasizmi?')) return;
    try {
      await api('/api/admin/prize/questions/' + id, { method: 'DELETE' });
      toast('O\'chirildi');
      loadPrizeTab();
    } catch (err) { toast(err.message, true); }
  });

  // ---------- Javoblar jadvali ----------
  let matrix = null;
  async function loadMatrix() {
    try { matrix = await api('/api/admin/matrix'); } catch (e) { return; }
    renderMatrix();
  }
  function renderMatrix() {
    if (!matrix) return;
    const q = $('m-search').value.trim().toLowerCase();
    const sort = $('m-sort').value;
    let rows = matrix.rows.filter((r) => !q || r.full_name.toLowerCase().includes(q));
    if (sort === 'points') rows.sort((a, b) => b.points - a.points || b.answered - a.answered);
    else if (sort === 'new') rows.sort((a, b) => b.id - a.id);
    else rows.sort((a, b) => a.full_name.localeCompare(b.full_name));
    $('m-legend').innerHTML = matrix.categories.map((c) => `${catTag(c)} <small class="muted">${fmtPts(c.points)} ball</small>`).join(' &nbsp; ') +
      ' &nbsp; <span class="m-cell-demo timeout">⏱</span> <small class="muted">vaqt tugadi</small> &nbsp; <span class="m-cell-demo running">…</span> <small class="muted">javob bermoqda</small>';
    $('m-empty').hidden = rows.length > 0;
    const head = `<thead><tr><th class="m-name">Xodim</th>${matrix.questions
      .map((x) => `<th title="${esc(x.text)}">${x.number}-savol</th>`)
      .join('')}<th>Ball</th><th>Natija</th></tr></thead>`;
    const body = rows
      .map((r) => {
        const cells = r.cells
          .map((c) => {
            if (!c) return '<td class="m-c none">—</td>';
            if (c.state === 'running') return '<td class="m-c running" title="Hozir javob bermoqda">…</td>';
            if (c.state === 'timeout') return '<td class="m-c timeout" title="Vaqt tugadi">⏱<small>0</small></td>';
            return `<td class="m-c" style="--c:${c.category ? esc(c.category.color) : '#8a8a94'}" title="${esc(c.text || '')}${c.category ? ' — ' + esc(c.category.name) : ''}">
              <b>${esc(c.letter || '?')}${c.state === 'late' ? ' ⏱' : ''}</b><small>+${fmtPts(c.points)} · ${c.state === 'late' ? 'kech' : fmtSec(c.time_ms)}</small></td>`;
          })
          .join('');
        return `<tr data-pid="${r.id}"><td class="m-name"><b>${esc(r.full_name)}</b>${r.completed ? ' ✅' : ''}</td>${cells}
          <td class="m-pts">${fmtPts(r.points)}</td><td>${r.result ? catTag(r.result) : '<span class="muted">—</span>'}</td></tr>`;
      })
      .join('');
    $('m-table').innerHTML = head + '<tbody>' + body + '</tbody>';
  }
  $('m-search').addEventListener('input', renderMatrix);
  $('m-sort').addEventListener('change', renderMatrix);

  // ---------- Generatsiya ----------
  let pool = [];
  async function loadDraw() {
    let d;
    try { d = await api('/api/admin/draw'); } catch (e) { return; }
    pool = d.pool;
    $('pool-count').textContent = pool.length;
    $('draw-btn').disabled = pool.length === 0;
    if (!drawing && pool.length === 0 && !$('draw-name').classList.contains('win')) {
      $('draw-caption').textContent = 'Yulduzchali ishtirokchilar qolmadi';
    }
    $('winners').innerHTML = d.winners.length
      ? d.winners
          .slice()
          .reverse()
          .map(
            (w) => `<li><span class="nm">${esc(w.first_name + ' ' + w.last_name)}</span><span class="tm">${esc(fmtTime(w.won_at))}</span>
              <button class="btn btn-ghost btn-sm" data-unwin="${w.id}">↩ Qaytarish</button></li>`
          )
          .join('')
      : '<li style="background:transparent" class="muted">Hali g\'oliblar yo\'q</li>';
  }

  $('draw-btn').addEventListener('click', async () => {
    if (drawing || !pool.length) return;
    drawing = true;
    $('draw-btn').disabled = true;
    const nameEl = $('draw-name');
    nameEl.classList.remove('win');
    nameEl.classList.add('rolling');
    $('draw-caption').textContent = 'Tanlanmoqda...';

    let winner;
    try {
      winner = (await api('/api/admin/draw', { method: 'POST' })).winner;
    } catch (e) {
      toast(e.message, true);
      drawing = false;
      nameEl.classList.remove('rolling');
      loadDraw();
      return;
    }

    const names = pool.map((p) => p.first_name + ' ' + p.last_name);
    const start = performance.now();
    const duration = 3800;
    let last = 0;
    await new Promise((resolve) => {
      (function tick(t) {
        const el = t - start;
        const k = el / duration;
        const interval = 50 + Math.pow(k, 3) * 400;
        if (t - last > interval) {
          last = t;
          nameEl.textContent = names[Math.floor(Math.random() * names.length)];
        }
        if (el < duration) requestAnimationFrame(tick);
        else resolve();
      })(start);
    });

    nameEl.classList.remove('rolling');
    nameEl.textContent = winner.first_name + ' ' + winner.last_name;
    void nameEl.offsetWidth;
    nameEl.classList.add('win');
    $('draw-caption').textContent = '🎉 Tabriklaymiz! Sovg\'a sizniki! 🎁';
    drawing = false;
    loadDraw();
  });

  $('winners').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-unwin]');
    if (!b) return;
    try {
      await api('/api/admin/participants/' + b.dataset.unwin, { method: 'PATCH', body: { won: false } });
      loadDraw();
    } catch (err) { toast(err.message, true); }
  });

  $('draw-reset').addEventListener('click', async () => {
    if (!confirm('Barcha g\'oliblar ro\'yxatdan olinadi va yana generatsiyada qatnashadi. Davom etasizmi?')) return;
    try {
      await api('/api/admin/draw/reset', { method: 'POST' });
      $('draw-name').textContent = '🎁';
      $('draw-name').classList.remove('win');
      $('draw-caption').textContent = 'Generatsiya tugmasini bosing';
      loadDraw();
    } catch (err) { toast(err.message, true); }
  });

  // ---------- QR kodlar ----------
  const qrSrc = (data, format, dl) =>
    '/api/admin/qr?data=' + encodeURIComponent(data) + '&format=' + (format || 'svg') + (format === 'png' ? '&size=2000' : '') +
    (dl ? '&dl=' + encodeURIComponent(dl) : '');
  const slug = (s) => String(s || 'qr').toLowerCase().replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'qr';

  let qrMain = null;
  let qrExtra = [];

  async function loadQr() {
    let d;
    try { d = await api('/api/admin/qr-codes'); } catch (e) { return; }
    qrMain = d.main;
    qrExtra = d.extra;
    $('qr-main-img').src = qrSrc(qrMain.url, 'svg');
    $('qr-main-url').textContent = qrMain.url;
    $('qr-main-png').href = qrSrc(qrMain.url, 'png', 'viktorina-qr');
    $('qr-main-svg').href = qrSrc(qrMain.url, 'svg', 'viktorina-qr');

    $('qr-grid').innerHTML = qrExtra.length
      ? qrExtra
          .map(
            (q) => `<div class="qr-card" data-id="${q.id}">
              <img src="${esc(qrSrc(q.url, 'svg'))}" alt="${esc(q.title)}" loading="lazy" />
              <b>${esc(q.title)}</b>
              <small>${esc(q.url)}</small>
              <div class="qr-card-actions">
                <button class="btn btn-ghost btn-sm" data-qact="print">🖨</button>
                <a class="btn btn-ghost btn-sm" href="${esc(qrSrc(q.url, 'png', slug(q.title)))}">⬇ PNG</a>
                <button class="btn btn-danger btn-sm" data-qact="del">🗑</button>
              </div>
            </div>`
          )
          .join('')
      : '<p class="muted small">Hali qo\'shimcha QR kod yo\'q. Yuqoridagi formadan yarating.</p>';
  }

  function printPoster(title, url, heading, sub) {
    const w = window.open('', '_blank');
    if (!w) return toast('Brauzer yangi oynani blokladi. Pop-up\'ga ruxsat bering.', true);
    const img = location.origin + qrSrc(url, 'svg');
    w.document.write(`<!DOCTYPE html><html lang="uz"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;700;800&display=swap" rel="stylesheet">
      <style>
        @page { size: A4; margin: 14mm; }
        * { box-sizing: border-box; }
        body { margin: 0; font-family: Manrope, system-ui, sans-serif; color: #1b1b1f; text-align: center; }
        .p { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 18px; padding: 20px;
             border: 6px solid #ff5000; border-radius: 28px; }
        .logo { height: 70px; }
        h1 { font-size: 46px; margin: 6px 0 0; line-height: 1.1; }
        h1 span { color: #ff5000; }
        .sub { font-size: 22px; color: #555; margin: 0; max-width: 560px; }
        .qr { width: 118mm; height: 118mm; padding: 6px; border: 3px solid #ffd2bc; border-radius: 22px; }
        .url { font-size: 20px; font-weight: 700; color: #e04600; word-break: break-all; }
        .steps { font-size: 17px; color: #444; }
        @media print { .p { min-height: calc(297mm - 28mm); } }
      </style></head><body><div class="p">
        <img class="logo" src="${location.origin}/img/logo.png" alt="Uyda">
        <h1>${heading}</h1>
        <p class="sub">${esc(sub)}</p>
        <img class="qr" id="qr" src="${esc(img)}" alt="QR">
        <div class="url">${esc(url)}</div>
        <div class="steps">📱 Telefon kamerasini QR kodga qarating → havolani bosing</div>
      </div>
      <script>
        var i=document.getElementById('qr');
        function go(){ setTimeout(function(){ window.print(); }, 300); }
        if (i.complete) go(); else i.onload = go;
      <\/script></body></html>`);
    w.document.close();
  }

  $('qr-main-print').addEventListener('click', () => {
    if (!qrMain) return;
    printPoster(
      'Viktorina QR',
      qrMain.url,
      'Viktorinaga <span>qo\'shiling!</span> ⭐',
      'Skaner qiling, ism-familiyangizni kiriting va sovg\'alar o\'yinida ishtirok eting'
    );
  });

  $('qr-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('qr-title').value.trim();
    const url = $('qr-url').value.trim();
    if (!url) return;
    try {
      await api('/api/admin/qr-codes', { method: 'POST', body: { title, url } });
      $('qr-title').value = '';
      $('qr-url').value = '';
      toast('QR kod yaratildi ✓');
      loadQr();
    } catch (err) { toast(err.message, true); }
  });

  $('qr-grid').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-qact]');
    if (!b) return;
    const id = Number(b.closest('.qr-card').dataset.id);
    const q = qrExtra.find((x) => x.id === id);
    if (!q) return;
    if (b.dataset.qact === 'print') return printPoster(q.title, q.url, esc(q.title), 'Telefon kamerasi bilan skaner qiling');
    if (b.dataset.qact === 'del') {
      if (!confirm('"' + q.title + '" QR kodi o\'chirilsinmi?')) return;
      try {
        await api('/api/admin/qr-codes/' + id, { method: 'DELETE' });
        loadQr();
      } catch (err) { toast(err.message, true); }
    }
  });

  // ---------- Toifalar ----------
  async function fetchCategories() {
    const d = await api('/api/admin/categories');
    categories = d.categories;
    return categories;
  }

  function catDirty() {
    return !!document.querySelector('#cat-list .cat-card.dirty');
  }

  async function loadCategories() {
    try { await fetchCategories(); } catch (e) { return; }
    $('cat-list').innerHTML = categories
      .map(
        (c, i) => `<div class="cat-card" data-id="${c.id}" style="--c:${esc(c.color)}">
          <div class="cat-head">
            <span class="cat-dot"></span>
            <input class="cat-name" maxlength="80" value="${esc(c.name)}" placeholder="Toifa nomi" />
            <button class="icon-btn" data-cact="up" ${i === 0 ? 'disabled' : ''} title="Yuqoriga">↑</button>
            <button class="icon-btn" data-cact="down" ${i === categories.length - 1 ? 'disabled' : ''} title="Pastga">↓</button>
          </div>
          <label class="field cat-points"><span>Ball — shu toifadagi javob uchun</span>
            <input type="number" class="cat-pts" min="0" max="100" step="0.5" value="${c.points}" /></label>
          <label class="field"><span>Natija matni — shu toifaga chiqqan xodim ko'radi</span>
            <textarea class="cat-text" maxlength="3000" rows="4" placeholder="Masalan: Sizda yetakchilik qobiliyati bor...">${esc(c.result_text)}</textarea></label>
          <div class="cat-actions">
            <button class="btn btn-danger btn-sm" data-cact="del">🗑 O'chirish</button>
            <button class="btn btn-primary btn-sm" data-cact="save">Saqlash</button>
          </div>
        </div>`
      )
      .join('');
  }

  $('cat-list').addEventListener('input', (e) => {
    const card = e.target.closest('.cat-card');
    if (card) card.classList.add('dirty');
  });

  $('cat-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-cact]');
    if (!b) return;
    const card = b.closest('.cat-card');
    const id = Number(card.dataset.id);
    const act = b.dataset.cact;
    try {
      if (act === 'save') {
        await api('/api/admin/categories/' + id, {
          method: 'PUT',
          body: {
            name: card.querySelector('.cat-name').value,
            result_text: card.querySelector('.cat-text').value,
            points: Number(card.querySelector('.cat-pts').value) || 0,
          },
        });
        card.classList.remove('dirty');
        toast('Toifa saqlandi ✓');
      } else if (act === 'del') {
        if (!confirm('Toifa o\'chirilsinmi? Unga biriktirilgan variantlar toifasiz qoladi.')) return;
        await api('/api/admin/categories/' + id, { method: 'DELETE' });
        toast('Toifa o\'chirildi');
      } else {
        const ids = categories.map((c) => c.id);
        const i = ids.indexOf(id);
        const j = act === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        await api('/api/admin/categories/reorder', { method: 'POST', body: { ids } });
      }
      loadCategories();
    } catch (err) { toast(err.message, true); }
  });

  $('add-category').addEventListener('click', async () => {
    try {
      await api('/api/admin/categories', { method: 'POST', body: { name: 'Yangi toifa', result_text: '', points: categories.length + 1 } });
      await loadCategories();
      const last = [...document.querySelectorAll('#cat-list .cat-name')].pop();
      if (last) { last.focus(); last.select(); }
    } catch (err) { toast(err.message, true); }
  });

  // ---------- Tablo boshqaruvi ----------
  let tabloCur = null;
  $('tb-show-prize').addEventListener('change', async (e) => {
    const cur = tabloCur || { mode: 'overview' };
    try {
      await api('/api/admin/display', {
        method: 'POST',
        body: { mode: cur.mode, question_id: cur.question_id || null, show_prize: e.target.checked },
      });
      toast(e.target.checked ? 'Bosh ekranda sovg\'ali o\'yin jadvali ko\'rsatiladi' : 'Bosh ekrandan olib tashlandi');
      loadTablo();
    } catch (err) { toast(err.message, true); }
  });

  $('tb-pz-filter').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-pf]');
    if (!b) return;
    const cur = tabloCur || { mode: 'overview' };
    const pf = Number(b.dataset.pf);
    try {
      await api('/api/admin/display', {
        method: 'POST',
        body: { mode: cur.mode, question_id: cur.question_id || null, prize_filter: pf },
      });
      toast(pf ? 'Tabloda faqat ' + pf + ' ta to\'g\'ri topganlar' : 'Tabloda hammasi ko\'rsatiladi');
      loadTablo();
    } catch (err) { toast(err.message, true); }
  });

  async function loadTablo() {
    let d;
    try { d = await api('/api/admin/display?prize=1'); } catch (e) { return; }
    const cur = d.display;
    $('tb-show-prize').checked = cur.show_prize !== false;
    tabloCur = cur;
    const pzN = d.prize ? d.prize.questions.length : 0;
    const cnt = (k) => (d.prize ? (d.prize.groups.find((g) => g.correct === k) || { people: [] }).people.length : 0);
    const pfCur = Number(cur.prize_filter) || 0;
    const chip = (k, label) => `<button type="button" class="tb-chip${pfCur === k ? ' on' : ''}" data-pf="${k}">${label}</button>`;
    let chips = chip(0, 'Hammasi');
    for (let k = pzN; k >= 1; k--) chips += chip(k, `Faqat ${k} ta to'g'ri <small>${cnt(k)}</small>`);
    $('tb-pz-filter').innerHTML = pzN ? chips : '<span class="muted">Sovg\'ali o\'yin savollari yo\'q</span>';
    const isCur = (mode, qid) => cur.mode === mode && (mode !== 'question' || cur.question_id === qid);
    const btn = (mode, qid, title, sub) => `<button class="tb-item${isCur(mode, qid) ? ' on' : ''}" data-mode="${mode}" ${
      qid ? `data-qid="${qid}"` : ''
    }><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}${isCur(mode, qid) ? '<i>📺 Hozir tabloda</i>' : ''}</button>`;
    const st = d.stats;
    $('tablo-modes').innerHTML =
      btn('overview', null, '📊 Umumiy statistika', `Barcha savollar · ${st.totals.participants} ishtirokchi`) +
      btn('prize', null, '🎯 Sovg\'ali o\'yin reytingi', '3/2/1 ta to\'g\'ri topganlar, vaqt bo\'yicha') +
      btn('results', null, '🏆 Natijalar (toifalar)', `${st.totals.completed} kishi yakunlagan`) +
      btn('leaderboard', null, '🏅 Reyting', 'Eng ko\'p ball to\'plagan xodimlar') +
      btn('live', null, '👀 Jonli kuzatuv', 'Har bir xodim qaysi javobni belgilagani') +
      btn('qr', null, '📱 QR kod', 'Xodimlar skaner qilib kirishi uchun');
    $('tablo-questions').innerHTML = st.questions.length
      ? st.questions
          .map((q) => btn('question', q.id, `${q.number}-savol`, esc(q.text) + ` · ${q.answered} javob`))
          .join('')
      : '<p class="muted">Savollar yo\'q</p>';
  }

  document.querySelector('#tab-tablo').addEventListener('click', async (e) => {
    const b = e.target.closest('.tb-item');
    if (!b) return;
    try {
      await api('/api/admin/display', {
        method: 'POST',
        body: { mode: b.dataset.mode, question_id: b.dataset.qid ? Number(b.dataset.qid) : null },
      });
      loadTablo();
    } catch (err) { toast(err.message, true); }
  });

  boot();
})();
