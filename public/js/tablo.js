(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let socket = null;
  let timer = null;
  let lastMode = '';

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
      throw new Error('auth');
    }
    if (!res.ok) throw new Error(data.error || 'Xatolik');
    return data;
  }

  function showLogin() {
    $('screen').hidden = true;
    $('login').hidden = false;
    if (socket) { socket.disconnect(); socket = null; }
  }

  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('lg-error').textContent = '';
    try {
      await api('/api/admin/login', { method: 'POST', body: { username: $('lg-user').value, password: $('lg-pass').value } });
      $('lg-pass').value = '';
      start();
    } catch (err) {
      $('lg-error').textContent = err.message === 'auth' ? 'Login yoki parol noto\'g\'ri.' : err.message;
    }
  });

  function start() {
    $('login').hidden = true;
    $('screen').hidden = false;
    if (!socket && typeof io !== 'undefined') {
      socket = io('/admin', { transports: ['websocket', 'polling'] });
      socket.on('connect', () => $('live').classList.add('on'));
      socket.on('disconnect', () => $('live').classList.remove('on'));
      socket.on('changed', () => {
        clearTimeout(timer);
        timer = setTimeout(load, 300);
      });
    }
    load();
  }

  // Socket uzilib qolsa ham — har 20 soniyada yangilash
  setInterval(() => { if (!$('screen').hidden) load(); }, 20000);

  function tag(c) {
    return c ? `<span class="ctag" style="--c:${esc(c.color)}">${esc(c.name)}</span>` : '';
  }

  function bars(options, total, opts) {
    opts = opts || {};
    const max = Math.max(1, total);
    return options
      .map((o, i) => {
        const pct = Math.round((o.count / max) * 100);
        const color = o.category ? o.category.color : o.color || null;
        return `<div class="brow${o.is_correct ? ' ok' : ''}" ${color ? `style="--c:${esc(color)}"` : ''}>
          <div class="btop">
            <span class="bt">${opts.letters === false ? '' : `<b class="ltr">${LETTERS[i] || i + 1}</b>`}${esc(o.text || o.name)}${
              opts.tags === false ? '' : tag(o.category)
            }${o.is_correct ? '<span class="okt">✓</span>' : ''}</span>
            <span class="bn">${o.count}<small> · ${pct}%</small></span>
          </div>
          <div class="bar"><i style="width:${pct}%"></i></div>
        </div>`;
      })
      .join('');
  }

  function viewOverview(s) {
    const cards = s.questions
      .map(
        (q) => `<div class="ov-card${q.kind === 'main' ? ' main' : ''}">
          <div class="ov-head"><span class="num">${q.number}</span><span class="qt">${esc(q.text)}</span><span class="cnt">${q.answered} 👤</span></div>
          ${bars(q.options, q.answered)}
        </div>`
      )
      .join('');
    const res = `<div class="ov-card res">
        <div class="ov-head"><span class="num">🏆</span><span class="qt">Natijalar</span><span class="cnt">${s.totals.completed} ✔</span></div>
        ${bars(s.results.map((r) => ({ ...r, text: r.name })), s.totals.completed, { letters: false, tags: false })}
      </div>`;
    return `<div class="ov-grid">${s.questions.length ? res + cards : '<p class="empty">Hali savollar yo\'q</p>'}</div>`;
  }

  function viewResults(s) {
    return `<div class="big">
      <div class="big-q"><span class="num">🏆</span><h1>Natijalar: jamoamiz kelajakda o'zini qanday ko'radi?</h1></div>
      <div class="big-sub">${s.totals.completed} kishi yakunladi</div>
      <div class="big-bars">${bars(s.results.map((r) => ({ ...r, text: r.name })), s.totals.completed, { letters: false, tags: false })}</div>
    </div>`;
  }

  function viewQuestion(s, qid) {
    const q = s.questions.find((x) => x.id === qid);
    if (!q) return '<p class="empty">Savol topilmadi</p>';
    return `<div class="big">
      <div class="big-q"><span class="num">${q.number}</span><h1>${esc(q.text)}</h1></div>
      <div class="big-sub">${q.answered} kishi javob berdi${q.has_correct ? ` · to'g'ri: ${q.correct}` : ''}</div>
      <div class="big-bars">${bars(q.options, q.answered)}</div>
    </div>`;
  }

  function viewQr(url) {
    return `<div class="qr-view">
      <img src="/api/admin/qr?format=svg&data=${encodeURIComponent(url)}" alt="QR" />
      <div>
        <h1>Viktorinaga qo'shiling!</h1>
        <p>Telefon kamerasi bilan QR kodni skaner qiling</p>
        <div class="qr-url">${esc(url.replace(/^https?:\/\//, '').replace(/\/$/, ''))}</div>
      </div>
    </div>`;
  }

  async function load() {
    let d;
    try { d = await api('/api/admin/display'); } catch (e) { return; }
    const s = d.stats;
    const t = s.totals;
    $('tb-nums').innerHTML = `<span><b>${t.participants}</b> ishtirokchi</span><span><b>${t.completed}</b> yakunladi</span>`;
    const m = d.display;
    let html;
    if (m.mode === 'results') html = viewResults(s);
    else if (m.mode === 'question') html = viewQuestion(s, m.question_id);
    else if (m.mode === 'qr') html = viewQr(d.url);
    else html = viewOverview(s);
    const key = m.mode + ':' + (m.question_id || '');
    const view = $('view');
    if (key !== lastMode) {
      view.classList.remove('enter');
      void view.offsetWidth;
      view.classList.add('enter');
      lastMode = key;
    }
    view.innerHTML = html;
  }

  api('/api/admin/me').then(start).catch(() => {});
})();
