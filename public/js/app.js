(function () {
  'use strict';

  const TOKEN_KEY = 'uyda_quiz_token';
  const $ = (id) => document.getElementById(id);
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

  const store = {
    get() { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } },
    set(v) { try { localStorage.setItem(TOKEN_KEY, v); } catch (e) { /* ignore */ } },
    clear() { try { localStorage.removeItem(TOKEN_KEY); } catch (e) { /* ignore */ } },
  };

  let token = store.get();
  let state = { questions: [], answers: {}, running: {}, idx: 0, participant: null };

  async function api(path, opts) {
    opts = opts || {};
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-Token'] = token;
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch (e) { /* ignore */ }
    if (!res.ok) {
      const err = new Error(data.error || 'Xatolik yuz berdi. Qayta urinib ko\'ring.');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function show(view) {
    ['view-register', 'view-prize', 'view-quiz', 'view-done', 'view-wait'].forEach((v) => { $(v).hidden = v !== view; });
    window.scrollTo(0, 0);
  }
  function loading(on) { $('loader').hidden = !on; }

  // ---------- Boshlash ----------
  async function init() {
    loading(true);
    try {
      const cfg = await api('/api/config');
      document.querySelectorAll('.team-name').forEach((el) => { el.textContent = cfg.team; });
    } catch (e) { /* ignore */ }

    if (token) {
      try {
        await loadQuiz();
        loading(false);
        return;
      } catch (e) {
        if (e.status === 401) { token = null; store.clear(); }
      }
    }
    loading(false);
    show('view-register');
    setTimeout(() => $('first_name').focus(), 50);
  }

  // ---------- Ro'yxatdan o'tish ----------
  $('reg-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const first = $('first_name').value.trim();
    const last = $('last_name').value.trim();
    $('reg-error').textContent = '';
    if (first.length < 2) { $('reg-error').textContent = 'Ismingizni kiriting.'; $('first_name').focus(); return; }
    if (last.length < 2) { $('reg-error').textContent = 'Familiyangizni kiriting.'; $('last_name').focus(); return; }
    $('reg-btn').disabled = true;
    loading(true);
    try {
      const data = await api('/api/register', { method: 'POST', body: { first_name: first, last_name: last } });
      token = data.token;
      store.set(token);
      await loadQuiz();
    } catch (e) {
      $('reg-error').textContent = e.message;
    } finally {
      $('reg-btn').disabled = false;
      loading(false);
    }
  });

  // ---------- Savollar ----------
  async function loadQuiz() {
    const data = await api('/api/quiz');
    state.questions = data.questions;
    state.answers = data.answers || {};
    state.running = data.running || {};
    state.participant = data.participant;

    if (data.participant.completed) return showDone();
    if (data.prize_pending) return loadPrize();
    if (!state.questions.length) return show('view-wait');

    const firstUnanswered = state.questions.findIndex((q) => !state.answers[q.id]);
    state.idx = firstUnanswered === -1 ? state.questions.length - 1 : firstUnanswered;
    $('quiz-user').textContent = data.participant.first_name + ' ' + data.participant.last_name;
    show('view-quiz');
    renderQuestion();
  }

  // ---------- Sovg'ali o'yin ----------
  let prize = null;
  async function loadPrize() {
    const d = await api('/api/prize');
    prize = { questions: d.questions, answers: d.answers || {}, busy: false };
    const p = state.participant;
    $('pz-user').textContent = p ? p.first_name + ' ' + p.last_name : '';
    show('view-prize');
    nextPrize();
  }
  function nextPrize() {
    const qs = prize.questions;
    const idx = qs.findIndex((q) => prize.answers[q.id] == null);
    const answered = qs.filter((q) => prize.answers[q.id] != null).length;
    $('pz-bar').style.width = Math.round((answered / Math.max(1, qs.length)) * 100) + '%';
    $('pz-error').textContent = '';
    if (idx === -1) {
      $('pz-play').hidden = true;
      $('pz-done').hidden = false;
      return;
    }
    $('pz-play').hidden = false;
    $('pz-done').hidden = true;
    const q = qs[idx];
    $('pz-counter').textContent = 'Savol ' + (idx + 1) + '/' + qs.length;
    $('pz-text').textContent = q.text;
    const wrap = $('pz-options');
    wrap.innerHTML = '';
    q.options.forEach((o, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'option k0';
      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = LETTERS[i] || i + 1;
      const t = document.createElement('span');
      t.className = 'otext';
      t.textContent = o.text;
      b.append(letter, t);
      b.addEventListener('click', () => answerPrize(q, o.id, b));
      wrap.appendChild(b);
    });
  }
  async function answerPrize(q, optionId, btn) {
    if (prize.busy) return;
    prize.busy = true;
    document.querySelectorAll('#pz-options .option').forEach((b) => {
      b.disabled = true;
      b.classList.toggle('selected', b === btn);
      b.classList.toggle('dim', b !== btn);
    });
    try {
      await api('/api/prize/answer', { method: 'POST', body: { question_id: q.id, option_id: optionId } });
      prize.answers[q.id] = optionId;
      await new Promise((r) => setTimeout(r, 450));
      window.scrollTo({ top: 0, behavior: 'smooth' });
      nextPrize();
    } catch (e) {
      if (e.status === 401) { store.clear(); location.reload(); return; }
      $('pz-error').textContent = e.message;
      document.querySelectorAll('#pz-options .option').forEach((b) => { b.disabled = false; b.classList.remove('dim', 'selected'); });
    } finally {
      prize.busy = false;
    }
  }
  $('pz-next').addEventListener('click', async () => {
    $('pz-next').disabled = true;
    loading(true);
    try {
      await loadQuiz();
    } catch (e) {
      $('pz-error').textContent = e.message;
    } finally {
      $('pz-next').disabled = false;
      loading(false);
    }
  });

  function youtubeId(url) {
    const m = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
    return m ? m[1] : null;
  }
  const mediaLabel = (v, i) => i + 1 + '-' + (v.kind === 'image' ? 'rasm' : 'video');

  // Katta ko'rinishdagi pleyer (fayl, YouTube yoki havola)
  function buildPlayer(v) {
    const box = document.createElement('div');
    box.className = 'q-media';
    if (v.kind === 'image') {
      const img = document.createElement('img');
      img.src = v.src;
      img.alt = '';
      box.classList.add('is-image');
      box.appendChild(img);
      return { el: box, video: null };
    }
    const yt = v.type !== 'file' && youtubeId(v.src);
    if (yt) {
      const iframe = document.createElement('iframe');
      iframe.src = 'https://www.youtube-nocookie.com/embed/' + yt + '?rel=0&playsinline=1&autoplay=1';
      iframe.allow = 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen';
      iframe.allowFullscreen = true;
      iframe.title = 'Video';
      box.appendChild(iframe);
      return { el: box, video: null };
    }
    const video = document.createElement('video');
    video.src = v.src;
    video.controls = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.preload = 'metadata';
    if (v.cover) video.poster = v.cover;
    box.appendChild(video);
    return { el: box, video };
  }

  // Galereya kartochkasi: muqova → YouTube rasmi → videodan kadr
  function buildThumb(v) {
    const wrap = document.createElement('div');
    wrap.className = 'thumb-media';
    const yt = v.type !== 'file' && youtubeId(v.src);
    if (v.kind === 'image' || v.cover || yt) {
      const img = document.createElement('img');
      img.alt = '';
      img.loading = 'lazy';
      img.src = v.kind === 'image' ? v.src : v.cover || 'https://i.ytimg.com/vi/' + yt + '/hqdefault.jpg';
      wrap.appendChild(img);
    } else if (v.type === 'file') {
      const vid = document.createElement('video');
      vid.src = v.src + '#t=1';
      vid.muted = true;
      vid.preload = 'metadata';
      vid.playsInline = true;
      vid.setAttribute('playsinline', '');
      wrap.appendChild(vid);
    }
    return wrap;
  }

  function renderGallery(q) {
    const g = $('gallery');
    g.innerHTML = '';
    const vids = q.videos || [];
    g.hidden = !vids.length;
    g.dataset.count = String(vids.length);
    vids.forEach((v, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'thumb' + (v.kind === 'image' ? ' img' : '');
      b.appendChild(buildThumb(v));
      const label = document.createElement('span');
      label.className = 'thumb-label';
      label.textContent = mediaLabel(v, i);
      b.appendChild(label);
      if (v.kind !== 'image') {
        const play = document.createElement('span');
        play.className = 'thumb-play';
        play.textContent = '▶';
        b.appendChild(play);
      }
      b.setAttribute('aria-label', mediaLabel(v, i) + ' — kattalashtirish');
      b.addEventListener('click', () => openLightbox(q, i));
      g.appendChild(b);
    });
  }

  // ---------- Lightbox (katta ekran) ----------
  let lb = null;
  function openLightbox(q, i) {
    const vids = q.videos || [];
    if (!vids.length) return;
    lb = { q, i: (i + vids.length) % vids.length };
    const v = vids[lb.i];
    $('vmodal-title').textContent = v.name && /-xodim$/.test(v.name) ? v.name : mediaLabel(v, lb.i);
    $('lb-count').textContent = lb.i + 1 + ' / ' + vids.length;
    $('vmodal-nav').hidden = vids.length < 2;
    const body = $('vmodal-body');
    body.innerHTML = '';
    const p = buildPlayer(v);
    body.appendChild(p.el);
    $('vmodal').hidden = false;
    document.body.style.overflow = 'hidden';
    if (p.video) {
      const pr = p.video.play();
      if (pr && pr.catch) pr.catch(() => {});
    }
  }
  function closeLightbox() {
    $('vmodal').hidden = true;
    $('vmodal-body').innerHTML = '';
    document.body.style.overflow = '';
    lb = null;
  }
  $('vmodal').addEventListener('click', (e) => { if (e.target.closest('[data-vclose]')) closeLightbox(); });
  $('lb-prev').addEventListener('click', () => lb && openLightbox(lb.q, lb.i - 1));
  $('lb-next').addEventListener('click', () => lb && openLightbox(lb.q, lb.i + 1));
  document.addEventListener('keydown', (e) => {
    if ($('vmodal').hidden) return;
    if (e.key === 'Escape') closeLightbox();
    if (e.key === 'ArrowLeft' && lb) openLightbox(lb.q, lb.i - 1);
    if (e.key === 'ArrowRight' && lb) openLightbox(lb.q, lb.i + 1);
  });
  // Surish (swipe) bilan almashtirish
  (function () {
    let sx = null;
    const body = $('vmodal-body');
    body.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; }, { passive: true });
    body.addEventListener('touchend', (e) => {
      if (sx === null || !lb) return;
      const dx = e.changedTouches[0].clientX - sx;
      sx = null;
      if (Math.abs(dx) > 60) openLightbox(lb.q, lb.i + (dx < 0 ? 1 : -1));
    }, { passive: true });
  })();

  // ---------- Taymer ----------
  let timerId = null;
  let deadline = 0;
  let limitMs = 0;
  let busy = false;
  function stopTimer() {
    clearInterval(timerId);
    timerId = null;
  }
  function startTimer(q, remaining, limit) {
    stopTimer();
    limitMs = limit;
    deadline = Date.now() + remaining;
    $('timer').hidden = false;
    const tick = () => {
      const left = Math.max(0, deadline - Date.now());
      $('timer-num').textContent = fmtClock(Math.ceil(left / 1000));
      $('timer-bar').style.width = (left / limitMs) * 100 + '%';
      $('timer').classList.toggle('warn', left <= 10000);
      if (left <= 0) {
        stopTimer();
        timeUp(q);
      }
    };
    tick();
    timerId = setInterval(tick, 100);
  }

  // soniya → "33:20" yoki "1:05:00"
  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h ? h + ':' + p(m) + ':' + p(s) : m + ':' + p(s);
  }

  function updateScore() {
    const p = state.participant;
    $('score').textContent = p && p.points != null ? fmtPts(p.points) : '0';
  }
  const fmtPts = (n) => (Math.round(n * 10) / 10).toString().replace('.', ',');

  function renderQuestion() {
    stopTimer();
    busy = false;
    const q = state.questions[state.idx];
    const total = state.questions.length;
    const ans = state.answers[q.id];

    $('q-counter').textContent = 'Savol ' + (state.idx + 1) + '/' + total;
    const answeredCount = state.questions.filter((x) => state.answers[x.id]).length;
    $('progress-bar').style.width = Math.round((answeredCount / total) * 100) + '%';
    $('q-text').textContent = q.text;
    $('quiz-error').textContent = '';
    $('feedback').hidden = true;
    $('timer').hidden = true;
    $('timer').classList.remove('over', 'warn');
    updateScore();
    renderGallery(q);

    const wrap = $('options');
    wrap.innerHTML = '';
    wrap.setAttribute('aria-label', q.text);
    const pics = q.kind === 'main';
    wrap.classList.toggle('pics', pics);
    wrap.dataset.count = String(q.options.length);
    if (pics) {
      const lbQ = { videos: q.options.map((o, i) => ({ kind: 'image', src: o.image || '', name: i + 1 + '-xodim' })) };
      q.options.forEach((o, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'option pic';
        b.dataset.id = o.id;
        const ph = document.createElement('span');
        ph.className = 'pic-img';
        if (o.image) {
          const img = document.createElement('img');
          img.src = o.image;
          img.alt = '';
          ph.appendChild(img);
        } else ph.textContent = '👤';
        const zoom = document.createElement('span');
        zoom.className = 'pic-zoom';
        zoom.textContent = '🔍';
        zoom.setAttribute('role', 'button');
        zoom.setAttribute('aria-label', 'Kattalashtirish');
        zoom.addEventListener('click', (e) => {
          e.stopPropagation();
          if (o.image) openLightbox(lbQ, i);
        });
        const t = document.createElement('span');
        t.className = 'pic-label';
        t.textContent = i + 1 + '-xodim';
        b.append(ph, zoom, t);
        b.addEventListener('click', () => submit(q, o.id));
        wrap.appendChild(b);
      });
    }
    if (!pics) q.options.forEach((o, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'option k' + (i % 4);
      b.dataset.id = o.id;
      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = LETTERS[i] || i + 1;
      const t = document.createElement('span');
      t.className = 'otext';
      t.textContent = o.text;
      b.append(letter, t);
      b.addEventListener('click', () => submit(q, o.id));
      wrap.appendChild(b);
    });

    const zone = $('answer-zone');
    zone.classList.remove('answered');
    zone.classList.add('open');

    if (ans) {
      showAnswered(q, ans, false);
    } else if (state.running[q.id] != null) {
      // Taymer avval boshlangan (sahifa yangilangan) — davom etadi
      openOptions(q, state.running[q.id], q.time_limit * 1000);
    } else {
      startQuestion(q);
    }

    $('next-btn').hidden = !ans;
    $('next-btn').textContent = state.idx === total - 1 ? 'Yakunlash ✓' : 'Keyingi savol →';

    const dots = $('dots');
    dots.innerHTML = '';
    if (total <= 30) {
      state.questions.forEach((x, i) => {
        const d = document.createElement('span');
        if (state.answers[x.id]) d.className = 'ans';
        if (i === state.idx) d.className = 'cur';
        dots.appendChild(d);
      });
    }
  }

  function openOptions(q, remaining, limit) {
    $('answer-zone').classList.add('open');
    if (remaining <= 0) return timeUp(q);
    startTimer(q, remaining, limit);
  }

  // Savol ochilishi bilan taymer serverda boshlanadi
  async function startQuestion(q) {
    $('timer').hidden = false;
    $('timer-num').textContent = fmtClock(q.time_limit);
    $('timer-bar').style.width = '100%';
    try {
      const r = await api('/api/start', { method: 'POST', body: { question_id: q.id } });
      if (r.answer) {
        state.answers[q.id] = r.answer;
        if (r.participant) state.participant = r.participant;
        renderQuestion();
        return;
      }
      if (state.questions[state.idx] !== q) return;
      state.running[q.id] = r.remaining_ms;
      openOptions(q, r.remaining_ms, r.limit_ms);
    } catch (e) {
      handleError(e);
    }
  }

  async function submit(q, optionId) {
    if (busy || state.answers[q.id]) return;
    busy = true;
    stopTimer();
    document.querySelectorAll('#options .option').forEach((b) => {
      b.disabled = true;
      if (optionId && Number(b.dataset.id) === optionId) b.classList.add('selected');
    });
    try {
      const body = optionId ? { question_id: q.id, option_ids: [optionId] } : { question_id: q.id, timeout: true };
      const r = await api('/api/answer', { method: 'POST', body });
      state.answers[q.id] = r.answer;
      delete state.running[q.id];
      state.participant = r.participant;
      showAnswered(q, r.answer, true);
      $('next-btn').hidden = false;
      updateScore();
      const answeredCount = state.questions.filter((x) => state.answers[x.id]).length;
      $('progress-bar').style.width = Math.round((answeredCount / state.questions.length) * 100) + '%';
      const dot = $('dots').children[state.idx];
      if (dot) dot.classList.add('ans');
    } catch (e) {
      busy = false;
      document.querySelectorAll('#options .option').forEach((b) => { b.disabled = false; });
      handleError(e);
    }
  }

  // Vaqt tugadi: variantlar ochiq qoladi, javob berish mumkin — faqat tezlik bali berilmaydi
  function timeUp(q) {
    stopTimer();
    if (state.answers[q.id]) return;
    $('timer').hidden = false;
    $('timer').classList.add('warn', 'over');
    $('timer-num').textContent = fmtClock(0);
    $('timer-bar').style.width = '0%';
    const fb = $('feedback');
    fb.hidden = false;
    fb.className = 'feedback late-note';
    fb.innerHTML = '<div class="fb-big">⏱ Vaqt tugadi</div><div class="fb-sub">Javobni baribir belgilang — tezlik bali berilmaydi, javob bali beriladi</div>';
  }

  function showAnswered(q, ans, fresh) {
    stopTimer();
    $('timer').hidden = true;
    const zone = $('answer-zone');
    zone.classList.add('open', 'answered');
    document.querySelectorAll('#options .option').forEach((b) => {
      b.disabled = true;
      const chosen = (ans.option_ids || []).includes(Number(b.dataset.id));
      b.classList.toggle('selected', chosen);
      b.classList.toggle('dim', !chosen);
    });
    const fb = $('feedback');
    fb.hidden = false;
    fb.className = 'feedback' + (ans.timed_out ? ' late' : '') + (fresh ? ' pop' : '');
    if (ans.timed_out && !(ans.option_ids || []).length) {
      fb.innerHTML = '<div class="fb-big">⏱ Vaqt tugadi</div><div class="fb-sub">Bu savol uchun 0 ball</div>';
    } else if (ans.timed_out) {
      fb.innerHTML =
        '<div class="fb-big">+' + fmtPts(ans.points) + ' ball</div>' +
        '<div class="fb-sub">⏱ Vaqt tugagan — tezlik: +0 &nbsp;·&nbsp; ✅ Javob: +' + fmtPts(ans.cat_points) + '</div>';
    } else {
      const sec = ans.time_ms != null ? (Math.round(ans.time_ms / 100) / 10).toString().replace('.', ',') : '';
      fb.innerHTML =
        '<div class="fb-big">+' + fmtPts(ans.points) + ' ball</div>' +
        '<div class="fb-sub">⚡ Tezlik: +' + fmtPts(ans.time_points) + (sec ? ' (' + sec + ' soniya)' : '') +
        ' &nbsp;·&nbsp; ✅ Javob: +' + fmtPts(ans.cat_points) + '</div>';
    }
  }

  function handleError(e) {
    if (e.status === 401) { store.clear(); location.reload(); return; }
    if (e.data && e.data.participant && e.data.participant.completed) return showDone();
    if (/yakunlagansiz/.test(e.message)) return showDone();
    if (e.data && e.data.prize) return loadPrize();
    $('quiz-error').textContent = e.message;
  }

  $('next-btn').addEventListener('click', async () => {
    const total = state.questions.length;
    const btn = $('next-btn');
    if (state.idx < total - 1) {
      state.idx++;
      renderQuestion();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const unanswered = state.questions.findIndex((x) => !state.answers[x.id]);
    if (unanswered > -1) {
      state.idx = unanswered;
      renderQuestion();
      $('quiz-error').textContent = 'Bu savolga hali javob berilmagan.';
      return;
    }
    btn.disabled = true;
    try {
      const res = await api('/api/finish', { method: 'POST' });
      state.participant = res.participant;
      showDone();
    } catch (e) {
      handleError(e);
    } finally {
      btn.disabled = false;
    }
  });

  // Yakundan keyin darhol registratsiya oynasiga qaytish (keyingi xodim shu qurilmadan kira oladi)
  function goHome() {
    token = null;
    store.clear();
    stopTimer();
    state = { questions: [], answers: {}, running: {}, idx: 0, participant: null };
    $('reg-form').reset();
    $('reg-error').textContent = '';
    $('gallery').innerHTML = '';
    show('view-register');
    setTimeout(() => $('first_name').focus(), 50);
  }

  function showDone() {
    // Natija serverda saqlangan — sahifa yangilansa registratsiya oynasi ochiladi
    token = null;
    store.clear();
    const p = state.participant;
    $('done-name').textContent = p ? p.first_name : '';
    const r = p && p.result;
    $('done-result').hidden = !r;
    if (r) {
      $('done-result').style.setProperty('--c', r.color);
      $('res-name').textContent = r.name;
      $('res-points').textContent = '⭐ Jami ball: ' + fmtPts(p.points || 0);
      $('res-text').textContent = r.text || '';
      const self = $('res-self');
      self.hidden = !r.self;
      if (r.self) {
        self.className = 'res-self ' + (r.match ? 'match' : 'diff');
        self.textContent = r.match
          ? '🎯 O\'zingizni ko\'rgan toifa: ' + r.self.name + ' — mos keldi!'
          : '🪞 O\'zingizni ko\'rgan toifa: ' + r.self.name;
      }
      const bars = $('res-bars');
      bars.innerHTML = '';
      (r.counts || []).forEach((c) => {
        const row = document.createElement('div');
        row.className = 'res-bar';
        row.style.setProperty('--c', c.color);
        const top = document.createElement('div');
        top.className = 'res-bar-top';
        const n = document.createElement('span');
        n.textContent = c.name;
        const p = document.createElement('b');
        p.textContent = (c.pct || 0) + '%';
        top.append(n, p);
        const bar = document.createElement('div');
        bar.className = 'res-bar-line';
        const i = document.createElement('i');
        bar.appendChild(i);
        row.append(top, bar);
        bars.appendChild(row);
        setTimeout(() => { i.style.width = (c.pct || 0) + '%'; }, 300);
      });
    }
    $('gallery').innerHTML = '';
    show('view-done');
    confetti();
  }

  $('done-home').addEventListener('click', goHome);

  function confetti() {
    const canvas = $('confetti');
    const ctx = canvas.getContext('2d');
    if (!ctx || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dpr = window.devicePixelRatio || 1;
    const resize = () => {
      canvas.width = innerWidth * dpr;
      canvas.height = innerHeight * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    window.addEventListener('resize', resize);
    const colors = ['#ff5000', '#ff8a4c', '#ffc7a8', '#ffd166', '#2b2240', '#ffffff'];
    const pieces = Array.from({ length: 160 }, () => ({
      x: Math.random() * innerWidth,
      y: -20 - Math.random() * innerHeight,
      w: 6 + Math.random() * 6,
      h: 8 + Math.random() * 8,
      vy: 2 + Math.random() * 3,
      vx: -1 + Math.random() * 2,
      r: Math.random() * Math.PI,
      vr: -0.1 + Math.random() * 0.2,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    const start = performance.now();
    (function frame(t) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      const running = t - start < 6000;
      let alive = 0;
      for (const p of pieces) {
        p.x += p.vx; p.y += p.vy; p.r += p.vr;
        if (p.y > innerHeight + 20 && running) { p.y = -20; p.x = Math.random() * innerWidth; }
        if (p.y <= innerHeight + 20) alive++;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.r);
        ctx.fillStyle = p.c;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      if (alive) requestAnimationFrame(frame);
      else ctx.clearRect(0, 0, innerWidth, innerHeight);
    })(start);
  }

  init();
})();
