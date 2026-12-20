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
  let state = { questions: [], answers: {}, idx: 0, participant: null, selection: [], seen: {} };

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
    ['view-register', 'view-quiz', 'view-done', 'view-wait'].forEach((v) => { $(v).hidden = v !== view; });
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
    state.participant = data.participant;

    if (data.participant.completed) return showDone();
    if (!state.questions.length) return show('view-wait');

    const firstUnanswered = state.questions.findIndex((q) => !state.answers[q.id]);
    state.idx = firstUnanswered === -1 ? state.questions.length - 1 : firstUnanswered;
    $('quiz-user').textContent = data.participant.first_name + ' ' + data.participant.last_name;
    show('view-quiz');
    renderQuestion();
  }

  function youtubeId(url) {
    const m = String(url).match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/))([\w-]{11})/);
    return m ? m[1] : null;
  }

  // Bitta video pleyer (fayl, YouTube yoki to'g'ridan-to'g'ri havola)
  function buildPlayer(v, label) {
    const box = document.createElement('div');
    box.className = 'q-media';
    const yt = v.type !== 'file' && youtubeId(v.src);
    if (yt) {
      const iframe = document.createElement('iframe');
      iframe.src = 'https://www.youtube-nocookie.com/embed/' + yt + '?rel=0&playsinline=1';
      iframe.allow = 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen';
      iframe.allowFullscreen = true;
      iframe.title = label || 'Video';
      box.appendChild(iframe);
      return { el: box, video: null };
    }
    const video = document.createElement('video');
    video.src = v.src;
    video.controls = true;
    video.playsInline = true;
    video.setAttribute('playsinline', '');
    video.preload = 'metadata';
    box.appendChild(video);

    const cover = document.createElement('button');
    cover.type = 'button';
    cover.className = 'play-cover';
    cover.setAttribute('aria-label', 'Videoni ko\'rish');
    cover.innerHTML = '<span class="play-btn">▶</span><span class="play-label"></span>';
    cover.querySelector('.play-label').textContent = (label ? label + ' — ' : '') + 'ko\'rish uchun bosing';
    cover.addEventListener('click', () => {
      cover.remove();
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    });
    video.addEventListener('play', () => cover.remove(), { once: true });
    box.appendChild(cover);
    return { el: box, video };
  }

  // Savol videolari — karusel: tepada video nomi, ‹ › tugmalari, surish (swipe), nuqtalar
  let carousel = null;
  function renderCarousel(q) {
    const box = $('q-videos');
    box.innerHTML = '';
    const vids = q.videos || [];
    if (!vids.length) return null;
    const multi = vids.length > 1;
    const root = document.createElement('div');
    root.className = 'carousel';
    root.innerHTML = `
      <div class="car-head">
        <button type="button" class="car-nav prev" aria-label="Oldingi video" ${multi ? '' : 'hidden'}>‹</button>
        <div class="car-title"><small class="car-count"></small><b class="car-name"></b></div>
        <button type="button" class="car-nav next" aria-label="Keyingi video" ${multi ? '' : 'hidden'}>›</button>
      </div>
      <div class="car-viewport"><div class="car-track"></div></div>
      <div class="car-dots" ${multi ? '' : 'hidden'}></div>`;
    const track = root.querySelector('.car-track');
    const dots = root.querySelector('.car-dots');
    const names = vids.map((v, i) => i + 1 + '-video');
    const players = vids.map((v, i) => {
      const slide = document.createElement('div');
      slide.className = 'car-slide';
      const p = buildPlayer(v, '');
      slide.appendChild(p.el);
      track.appendChild(slide);
      const d = document.createElement('button');
      d.type = 'button';
      d.setAttribute('aria-label', names[i]);
      d.addEventListener('click', () => go(i));
      dots.appendChild(d);
      return p;
    });
    let cur = 0;
    function go(i, autoplay) {
      cur = (i + vids.length) % vids.length;
      track.style.transform = 'translateX(' + -cur * 100 + '%)';
      root.querySelector('.car-name').textContent = names[cur];
      root.querySelector('.car-count').textContent = multi ? cur + 1 + '/' + vids.length : '🎬';
      [...dots.children].forEach((d, j) => d.classList.toggle('on', j === cur));
      players.forEach((p, j) => { if (j !== cur && p.video && !p.video.paused) p.video.pause(); });
      if (autoplay && players[cur].video) {
        const pr = players[cur].video.play();
        if (pr && pr.then) pr.then(() => { const c = players[cur].el.querySelector('.play-cover'); if (c) c.remove(); }).catch(() => {});
      }
    }
    players.forEach((p, i) => {
      if (!p.video) return;
      p.video.addEventListener('ended', () => {
        dots.children[i].classList.add('seen');
        if (i + 1 < vids.length) go(i + 1, true);
        else $('q-text').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
    root.querySelector('.prev').addEventListener('click', () => go(cur - 1));
    root.querySelector('.next').addEventListener('click', () => go(cur + 1));
    // Surish (swipe)
    let sx = null, sy = 0;
    const vp = root.querySelector('.car-viewport');
    vp.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    vp.addEventListener('touchend', (e) => {
      if (sx === null || !multi) return;
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      sx = null;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(cur + (dx < 0 ? 1 : -1));
    }, { passive: true });
    box.appendChild(root);
    go(0);
    return { go, srcs: vids.map((v) => v.src), root };
  }

  // 1-bosqich: savolning barcha videolari ketma-ket, so'ng "Savolga o'tish"
  function renderVideoList(q) {
    const list = $('video-list');
    list.innerHTML = '';
    const vids = q.videos || [];
    $('stage-title').textContent =
      vids.length > 1 ? 'Avval ' + vids.length + ' ta videoni ko\'ring, so\'ng savolga o\'ting' : 'Avval videoni ko\'ring, so\'ng savolga o\'ting';
    const players = vids.map((v, i) => {
      const item = document.createElement('div');
      item.className = 'video-item';
      if (vids.length > 1) {
        const h = document.createElement('div');
        h.className = 'video-label';
        h.textContent = '🎬 ' + (i + 1) + '-video';
        item.appendChild(h);
      }
      const p = buildPlayer(v, vids.length > 1 ? i + 1 + '-video' : '');
      item.appendChild(p.el);
      list.appendChild(item);
      return { item, ...p };
    });
    players.forEach((p, i) => {
      if (!p.video) return;
      // Bir vaqtda faqat bitta video o'ynasin
      p.video.addEventListener('play', () => {
        players.forEach((o) => { if (o !== p && o.video && !o.video.paused) o.video.pause(); });
      });
      // Tugagach — keyingi videoga yoki "Savolga o'tish" tugmasiga
      p.video.addEventListener('ended', () => {
        p.item.classList.add('seen');
        const next = players[i + 1];
        if (next) {
          next.item.scrollIntoView({ behavior: 'smooth', block: 'center' });
          if (next.video) {
            const c = next.el.querySelector('.play-cover');
            const pr = next.video.play();
            if (pr && pr.then) pr.then(() => c && c.remove()).catch(() => {});
          }
        } else {
          $('to-question').scrollIntoView({ behavior: 'smooth', block: 'center' });
          $('to-question').classList.add('pulse');
        }
      });
    });
  }

  function setStage(stage, q) {
    const videoStage = stage === 'videos';
    $('video-stage').hidden = !videoStage;
    $('q-body').hidden = videoStage;
    $('next-btn').hidden = videoStage;
    $('to-question').classList.remove('pulse');
    $('q-videos').innerHTML = '';
    $('video-list').innerHTML = '';
    $('q-videos').hidden = true;
    $('replay-btn').textContent = '🎬 Videolarni qayta ko\'rish';
    if (videoStage) {
      renderVideoList(q);
    } else {
      $('video-list').innerHTML = '';
      $('replay-btn').hidden = !(q.videos || []).length;
    }
  }

  $('to-question').addEventListener('click', () => {
    const q = state.questions[state.idx];
    state.seen[q.id] = true;
    setStage('question', q);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });

  $('replay-btn').addEventListener('click', () => {
    const q = state.questions[state.idx];
    const box = $('q-videos');
    if (box.hidden) {
      carousel = renderCarousel(q);
      box.hidden = false;
      $('replay-btn').textContent = '✕ Videolarni yopish';
    } else {
      box.innerHTML = '';
      box.hidden = true;
      $('replay-btn').textContent = '🎬 Videolarni qayta ko\'rish';
    }
  });

  // Variant videosi uchun oyna
  function openVideoModal(src, title) {
    $('vmodal-title').textContent = title;
    const body = $('vmodal-body');
    body.innerHTML = '';
    const p = buildPlayer({ type: 'file', src }, '');
    body.appendChild(p.el);
    $('vmodal').hidden = false;
    document.body.style.overflow = 'hidden';
    if (p.video) {
      const pr = p.video.play();
      if (pr && pr.then) pr.then(() => { const c = p.el.querySelector('.play-cover'); if (c) c.remove(); }).catch(() => {});
    }
  }
  function closeVideoModal() {
    $('vmodal').hidden = true;
    $('vmodal-body').innerHTML = '';
    document.body.style.overflow = '';
  }
  $('vmodal').addEventListener('click', (e) => { if (e.target.closest('[data-vclose]')) closeVideoModal(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('vmodal').hidden) closeVideoModal(); });

  function renderQuestion() {
    const q = state.questions[state.idx];
    const total = state.questions.length;
    state.selection = (state.answers[q.id] || []).slice();

    $('q-counter').textContent = 'Savol ' + (state.idx + 1) + '/' + total;
    const answeredCount = state.questions.filter((x) => state.answers[x.id]).length;
    $('progress-bar').style.width = Math.round((answeredCount / total) * 100) + '%';
    $('q-text').textContent = q.text;
    $('q-hint').hidden = !q.multiple;
    $('quiz-error').textContent = '';
    const hasVideos = (q.videos || []).length > 0;
    $('video-stage').hidden = true;
    $('video-list').innerHTML = '';
    $('q-body').hidden = false;
    $('next-btn').hidden = false;
    $('replay-btn').hidden = true;
    $('q-videos').hidden = !hasVideos;
    carousel = hasVideos ? renderCarousel(q) : null;

    const wrap = $('options');
    wrap.innerHTML = '';
    wrap.setAttribute('aria-label', q.text);
    q.options.forEach((o, i) => {
      const line = document.createElement('div');
      line.className = 'option-line';

      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'option' + (q.multiple ? ' multi' : '');
      b.dataset.id = o.id;
      b.setAttribute('role', q.multiple ? 'checkbox' : 'radio');
      const letter = document.createElement('span');
      letter.className = 'letter';
      letter.textContent = LETTERS[i] || i + 1;
      const t = document.createElement('span');
      t.className = 'otext';
      t.textContent = o.text;
      b.append(letter, t);
      b.addEventListener('click', () => toggleOption(q, o.id));
      line.appendChild(b);

      if (o.video) {
        const vb = document.createElement('button');
        vb.type = 'button';
        vb.className = 'ovideo';
        const k = carousel ? carousel.srcs.indexOf(o.video) : -1;
        vb.innerHTML = '<span aria-hidden="true">▶</span><small>' + (k > -1 ? k + 1 + '-video' : 'Video') + '</small>';
        vb.setAttribute('aria-label', (LETTERS[i] || i + 1) + ' variant videosini ko\'rish');
        vb.addEventListener('click', () => {
          if (k > -1 && carousel) {
            carousel.go(k, true);
            carousel.root.scrollIntoView({ behavior: 'smooth', block: 'start' });
          } else openVideoModal(o.video, (LETTERS[i] || i + 1) + '. ' + o.text);
        });
        line.appendChild(vb);
      }
      wrap.appendChild(line);
    });
    paintSelection();

    $('prev-btn').style.visibility = state.idx === 0 ? 'hidden' : 'visible';
    $('next-btn').textContent = state.idx === total - 1 ? 'Yakunlash ✓' : 'Keyingi →';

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

  function toggleOption(q, id) {
    if (q.multiple) {
      const i = state.selection.indexOf(id);
      if (i > -1) state.selection.splice(i, 1);
      else state.selection.push(id);
    } else {
      state.selection = [id];
    }
    $('quiz-error').textContent = '';
    paintSelection();
  }

  function paintSelection() {
    document.querySelectorAll('#options .option').forEach((el) => {
      const on = state.selection.includes(Number(el.dataset.id));
      el.classList.toggle('selected', on);
      el.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }

  function sameSet(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    return a.every((x) => b.includes(x));
  }

  $('next-btn').addEventListener('click', async () => {
    const q = state.questions[state.idx];
    if (!state.selection.length) {
      $('quiz-error').textContent = 'Iltimos, javobni belgilang.';
      return;
    }
    const btn = $('next-btn');
    btn.disabled = true;
    try {
      if (!sameSet(state.selection, state.answers[q.id])) {
        const res = await api('/api/answer', { method: 'POST', body: { question_id: q.id, option_ids: state.selection } });
        state.answers[q.id] = state.selection.slice();
        state.participant = res.participant;
      }
      const isLast = state.idx === state.questions.length - 1;
      if (isLast) {
        const unanswered = state.questions.findIndex((x) => !state.answers[x.id]);
        if (unanswered > -1) {
          state.idx = unanswered;
          renderQuestion();
          $('quiz-error').textContent = 'Bu savolga hali javob berilmagan.';
          return;
        }
        const res = await api('/api/finish', { method: 'POST' });
        state.participant = res.participant;
        showDone();
      } else {
        state.idx++;
        renderQuestion();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } catch (e) {
      if (e.status === 401) { store.clear(); location.reload(); return; }
      if (e.data && e.data.participant && e.data.participant.completed) return showDone();
      if (/yakunlagansiz/.test(e.message)) return showDone();
      if (e.status === 404) { await loadQuiz().catch(() => {}); }
      $('quiz-error').textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  });

  $('prev-btn').addEventListener('click', () => {
    if (state.idx > 0) {
      state.idx--;
      renderQuestion();
    }
  });

  // ---------- Yakun ----------
  // Yakundan keyin darhol registratsiya oynasiga qaytish (keyingi xodim shu qurilmadan kira oladi)
  function goHome() {
    token = null;
    store.clear();
    state = { questions: [], answers: {}, idx: 0, participant: null, selection: [], seen: {} };
    $('reg-form').reset();
    $('reg-error').textContent = '';
    $('q-videos').innerHTML = '';
    $('video-list').innerHTML = '';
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
    $('q-videos').innerHTML = '';
    $('video-list').innerHTML = '';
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
