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
      // Real vaqt: har bir javobda darhol yangilanadi (kutishsiz). Yangilanish ketayotganda yana
      // o'zgarish kelsa — tugashi bilan yana bir marta yuklanadi, hech narsa tushib qolmaydi.
      socket.on('connect', () => { $('live').classList.add('on'); liveLoad(); });
      socket.on('disconnect', () => $('live').classList.remove('on'));
      socket.on('changed', liveLoad);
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

  const fmtPts = (n) => (Math.round((Number(n) || 0) * 10) / 10).toString().replace('.', ',');
  const fmtSec = (ms) => (ms == null ? '—' : (Math.round(ms / 100) / 10).toString().replace('.', ',') + ' s');
  const medal = (i) => ['🥇', '🥈', '🥉'][i] || i + 1;

  function kpi(label, value, sub, color, icon) {
    return `<div class="kpi" style="--c:${color}"><div class="kpi-ic">${icon}</div><div class="kpi-l">${esc(label)}</div>
      <div class="kpi-v">${esc(value)}</div>${sub ? `<div class="kpi-s">${esc(sub)}</div>` : ''}</div>`;
  }

  // Doira (donut) diagramma — natija toifalari
  function donut(results, total) {
    const sum = results.reduce((n, r) => n + r.count, 0);
    let acc = 0;
    const parts = sum
      ? results.filter((r) => r.count).map((r) => {
          const a = (acc / sum) * 360;
          acc += r.count;
          return `${r.color} ${a}deg ${(acc / sum) * 360}deg`;
        })
      : ['#ece6e2 0deg 360deg'];
    const legend = results
      .map((r) => `<li style="--c:${esc(r.color)}"><i></i><span>${esc(r.name)}</span><b>${r.count}</b><small>${sum ? Math.round((r.count / sum) * 100) : 0}%</small></li>`)
      .join('');
    return `<div class="donut-wrap"><div class="donut" style="background:conic-gradient(${parts.join(',')})"><div class="donut-hole"><b>${total}</b><span>yakunladi</span></div></div>
      <ul class="legend">${legend}</ul></div>`;
  }

  // Savollar bo'yicha toifalar ulushi (ustma-ust chiziqlar)
  function stacks(questions) {
    return questions
      .map((q) => {
        const sum = q.cat_picks.reduce((n, c) => n + c.count, 0);
        const segs = sum
          ? q.cat_picks.filter((c) => c.count).map((c) => `<i style="--c:${esc(c.color)};flex:${c.count}">${Math.round((c.count / sum) * 100)}%</i>`).join('')
          : '<i class="none">javob yo\'q</i>';
        return `<div class="stk"><div class="stk-l"><b>${q.number}</b><span title="${esc(q.text)}">${esc(q.text)}</span></div><div class="stk-bar">${segs}</div></div>`;
      })
      .join('');
  }

  function leaderRows(list, n) {
    return list.length
      ? list.slice(0, n).map((p, i) => `<li class="r${i}"><span class="lr">${medal(i)}</span><span class="ln">${esc(p.name)}${p.result ? tag(p.result) : ''}</span><span class="lp">${fmtPts(p.points)}</span></li>`).join('')
      : '<li class="muted">Hali javoblar yo\'q</li>';
  }

  // Bosh ekran uchun ixcham sovg'ali o'yin jadvali
  // Sovg'ali o'yin guruhlari: filtr (0 = hammasi, k = faqat k ta to'g'ri topganlar)
  function pzPerson(p, i) {
    return `<li class="${p.done ? '' : 'wip'}"><span class="pr">${i + 1}</span><span class="pn">${esc(p.name)}${p.done ? '' : ' <em>…</em>'}</span><span class="pt">${clock(p.at_ms)}</span></li>`;
  }
  function pzCols(pz, filter, limit) {
    const n = pz.questions.length;
    const groups = pz.groups.filter((g) => g.correct > 0 && (!filter || g.correct === filter));
    return groups
      .map((g) => {
        const lim = filter ? limit * 3 : limit;
        return `<div class="pz-col${g.correct === n ? ' top' : ''}${filter ? ' wide' : ''}"><div class="pz-h"><b>${g.correct === n ? '🏆 ' : ''}${g.correct} ta to'g'ri</b><span>${g.people.length} kishi</span></div>
          <ol>${g.people.length
            ? g.people.slice(0, lim).map(pzPerson).join('') + (g.people.length > lim ? `<li class="more">+ yana ${g.people.length - lim} kishi</li>` : '')
            : '<li class="muted">Hali hech kim yo\'q</li>'}</ol></div>`;
      })
      .join('');
  }
  function prizePanel(pz, filter) {
    if (!pz || !pz.questions.length) return '';
    const t = pz.totals;
    return `<div class="panel pz-panel"><h3>🎯 Sovg'ali o'yin — ${filter ? 'faqat ' + filter + ' ta to\'g\'ri topganlar' : 'nechta to\'g\'ri topdi'} <small>qatnashmoqda ${t.started} · yakunladi ${t.done}</small></h3>
      <div class="pz-cols${filter ? ' one' : ''}">${pzCols(pz, filter, 8)}</div></div>`;
  }

  function viewOverview(s, pz, pf) {
    const t = s.totals;
    const kpis =
      kpi('Ishtirokchilar', t.participants, t.in_progress + ' kishi jarayonda', '#ff5000', '👥') +
      kpi('Yakunladi', t.completed, t.participants ? Math.round((t.completed / t.participants) * 100) + '% ishtirokchi' : '', '#16a34a', '✅') +
      kpi('O\'rtacha ball', fmtPts(t.avg_points), 'eng yuqori: ' + fmtPts(t.max_points), '#2563eb', '⭐') +
      kpi('O\'rtacha vaqt', fmtSec(t.avg_time_ms), t.timeouts ? '⏱ vaqti tugagan: ' + t.timeouts : 'bitta javobga', '#9333ea', '⚡') +
      kpi('Ko\'p chiqqan toifa', t.top_category ? t.top_category.name : '—', t.top_category ? t.top_category.count + ' kishi' : '', t.top_category ? t.top_category.color : '#f59e0b', '🏆');
    const qrows = s.questions
      .map((q) => `<tr><td><b>${q.number}</b></td><td class="qt">${esc(q.text)}</td><td>${q.answered}</td><td>${fmtSec(q.avg_time_ms)}</td><td>${q.timeouts || 0}</td>
        <td>${(() => { const top = q.cat_picks.slice().sort((a, b) => b.count - a.count)[0]; return top && top.count ? tag(top) : '—'; })()}</td></tr>`)
      .join('');
    return `<div class="dash">
      <div class="kpis">${kpis}</div>
      ${pz ? prizePanel(pz, pf) : ''}
      <div class="dash-row">
        <div class="panel"><h3>Natijalar — toifalar</h3>${donut(s.results, t.completed)}</div>
        <div class="panel wide"><h3>Savollar bo'yicha javoblar toifasi</h3>${s.questions.length ? stacks(s.questions) : '<p class="empty">Hali savollar yo\'q</p>'}</div>
        <div class="panel"><h3>🏅 Top 5</h3><ol class="lb">${leaderRows(s.leaderboard || [], 5)}</ol></div>
      </div>
      <div class="panel"><h3>Savollar statistikasi</h3><div class="tbl-wrap"><table class="tbl">
        <thead><tr><th>#</th><th>Savol</th><th>Javob berdi</th><th>O'rtacha vaqt</th><th>⏱ Tugagan</th><th>Ko'p tanlangan</th></tr></thead>
        <tbody>${qrows || '<tr><td colspan="6" class="muted">—</td></tr>'}</tbody></table></div></div>
    </div>`;
  }

  const clock = (ms) =>
    ms ? new Date(ms).toLocaleTimeString('uz-UZ', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '—';
  function viewPrize(pz, filter) {
    if (!pz || !pz.questions.length) return '<p class="empty">Sovg\'ali o\'yin savollari yo\'q</p>';
    const t = pz.totals;
    return `<div class="big pz-big">
      <div class="big-q"><span class="num">🎯</span><h1>Sovg'ali o'yin — ${filter ? 'faqat ' + filter + ' ta to\'g\'ri topganlar' : 'reyting'}</h1></div>
      <div class="big-sub">Qatnashmoqda: ${t.started} · yakunladi: ${t.done} · hammasini topdi: ${t.perfect} · <em>…</em> — hali javob bermoqda</div>
      <div class="pz-cols${filter ? ' one' : ''}">${pzCols(pz, filter, 12)}</div></div>`;
  }

  function viewLeaderboard(s) {
    return `<div class="big">
      <div class="big-q"><span class="num">🏅</span><h1>Reyting — eng ko'p ball to'plaganlar</h1></div>
      <div class="big-sub">Ball = javob tezligi + tanlangan javob toifasi</div>
      <ol class="lb big-lb">${leaderRows(s.leaderboard || [], 10)}</ol>
    </div>`;
  }

  function viewLive(m) {
    if (!m || !m.rows.length) return '<p class="empty">Hali ishtirokchilar yo\'q</p>';
    const rows = m.rows.slice().sort((a, b) => b.id - a.id);
    const head = `<tr><th class="ln">Xodim</th>${m.questions.map((q) => `<th>${q.number}</th>`).join('')}<th>Ball</th></tr>`;
    const body = rows
      .map((r) => `<tr><td class="ln">${esc(r.full_name)}${r.completed ? ' ✅' : ''}</td>${r.cells
        .map((c) => {
          if (!c) return '<td><span class="lc none">—</span></td>';
          if (c.state === 'running') return '<td><span class="lc running">…</span></td>';
          if (c.state === 'timeout') return '<td><span class="lc timeout">⏱</span></td>';
          return `<td><span class="lc" style="--c:${c.category ? esc(c.category.color) : '#8a8a94'}"><b>${esc(c.letter)}${c.state === 'late' ? '⏱' : ''}</b><small>+${fmtPts(c.points)}</small></span></td>`;
        })
        .join('')}<td class="lpts">${fmtPts(r.points)}</td></tr>`)
      .join('');
    const legend = m.categories.map((c) => tag(c)).join(' ');
    return `<div class="live-view"><div class="live-head"><h2>👀 Jonli kuzatuv — kim nimani belgiladi</h2><div class="live-legend">${legend}
      <span class="lc running">…</span> javob bermoqda <span class="lc timeout">⏱</span> vaqt tugadi</div></div>
      <div class="tbl-wrap"><table class="live-tbl"><thead>${head}</thead><tbody>${body}</tbody></table></div></div>`;
  }

  function viewResults(s) {
    return `<div class="big">
      <div class="big-q"><span class="num">🏆</span><h1>Natijalar: xodimlar qaysi toifaga mos chiqdi?</h1></div>
      <div class="big-sub">${s.totals.completed} kishi yakunladi</div>
      <div class="big-bars">${bars(s.results.map((r) => ({ ...r, text: r.name })), s.totals.completed, { letters: false, tags: false })}</div>
    </div>`;
  }

  function viewQuestion(s, qid) {
    const q = s.questions.find((x) => x.id === qid);
    if (!q) return '<p class="empty">Savol topilmadi</p>';
    return `<div class="big">
      <div class="big-q"><span class="num">${q.number}</span><h1>${esc(q.text)}</h1></div>
      <div class="big-sub">${q.answered} kishi javob berdi · o'rtacha vaqt ${fmtSec(q.avg_time_ms)}</div>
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

  let busy = false, again = false;
  async function liveLoad() {
    if (busy) { again = true; return; }
    busy = true;
    try { await load(); } catch (e) { /* keyingi hodisada qayta urinadi */ }
    busy = false;
    if (again) { again = false; liveLoad(); }
  }

  async function load() {
    let d;
    try { d = await api('/api/admin/display'); } catch (e) { return; }
    const s = d.stats;
    const t = s.totals;
    $('tb-nums').innerHTML = `<span><b>${t.participants}</b> ishtirokchi</span><span><b>${t.completed}</b> yakunladi</span><span>⭐ <b>${fmtPts(t.avg_points)}</b> o'rtacha</span>`;
    const m = d.display;
    let html;
    if (m.mode === 'results') html = viewResults(s);
    else if (m.mode === 'leaderboard') html = viewLeaderboard(s);
    else if (m.mode === 'prize') html = viewPrize(d.prize, Number(m.prize_filter) || 0);
    else if (m.mode === 'live') html = viewLive(d.matrix);
    else if (m.mode === 'question') html = viewQuestion(s, m.question_id);
    else if (m.mode === 'qr') html = viewQr(d.url);
    else html = viewOverview(s, m.show_prize !== false ? d.prize : null, Number(m.prize_filter) || 0);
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

  // Tablo: server vaqtincha javob bermasa qayta urinadi; login faqat sessiya tugaganda so'raladi
  (function bootTablo(attempt) {
    fetch('/api/admin/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((r) => {
        if (r.ok) return start();
        if (r.status === 401) return showLogin();
        throw new Error('retry');
      })
      .catch(() => setTimeout(() => bootTablo((attempt || 0) + 1), Math.min(5000, 1000 + (attempt || 0) * 500)));
  })();
})();
