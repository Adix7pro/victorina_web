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

  async function boot() {
    try {
      await api('/api/admin/me');
      startApp();
    } catch (e) {
      showLogin();
    }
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
    socket.on('disconnect', () => $('live').classList.remove('on'));
    socket.on('connect_error', () => $('live').classList.remove('on'));
    socket.on('changed', (ev) => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => refresh(ev && ev.type), 350);
    });
  }

  function refresh(type) {
    if (current === 'stats') loadStats();
    else if (current === 'participants') loadParticipants();
    else if (current === 'draw' && !drawing) loadDraw();
    else if (current === 'questions' && !editorOpen && type === 'questions') loadQuestions();
  }

  // ---------- Tablar ----------
  $('tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });

  function switchTab(tab) {
    if (!['stats', 'questions', 'participants', 'draw'].includes(tab)) tab = 'stats';
    current = tab;
    try { localStorage.setItem('uyda_admin_tab', tab); } catch (e) { /* ignore */ }
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab').forEach((s) => { s.hidden = s.id !== 'tab-' + tab; });
    if (tab === 'stats') loadStats();
    if (tab === 'questions') loadQuestions();
    if (tab === 'participants') loadParticipants();
    if (tab === 'draw') loadDraw();
  }

  function fullscreen(el) {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  }
  $('fullscreen').addEventListener('click', () => fullscreen($('tab-stats')));
  $('draw-fullscreen').addEventListener('click', () => fullscreen($('draw-stage')));

  // ---------- Statistika ----------
  function card(label, value, accent) {
    return `<div class="card${accent ? ' accent' : ''}"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div></div>`;
  }

  async function loadStats() {
    let s;
    try { s = await api('/api/admin/stats'); } catch (e) { return; }
    const t = s.totals;
    $('stat-cards').innerHTML =
      card('Ishtirokchilar', t.participants, true) +
      card('Yakunlaganlar', t.completed) +
      card('Yulduzchalilar ⭐', t.starred) +
      card('Savollar', t.questions) +
      card('Jami javoblar', t.answers);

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
              return `<div class="bar-row${o.is_correct ? ' correct' : ''}">
                <div class="bar-top"><span class="t">${LETTERS[i] || i + 1}. ${esc(o.text)}${o.is_correct ? '<span class="tag-ok">✓ To\'g\'ri</span>' : ''}</span>
                <span class="n">${o.count} · ${pct}%</span></div>
                <div class="bar"><i style="width:${pct}%"></i></div>${people}</div>`;
            })
            .join('');
          const cp = q.answered ? Math.round((q.correct / q.answered) * 100) : 0;
          return `<div class="sq">
            <div class="sq-head"><div class="sq-num">${q.number}</div><div>
              <div class="sq-title">${esc(q.text)}</div>
              <div class="sq-meta">Javob berdi: ${q.answered} · To'g'ri: <b>${q.correct}</b> (${cp}%)${q.multiple ? ' · bir nechta javobli' : ''}</div>
            </div></div>${rows}</div>`;
        })
        .join('');
    }

    const key = s.recent.length ? s.recent[0].name + s.recent[0].at + s.recent[0].question : '';
    const isNew = lastFeedKey && key !== lastFeedKey;
    lastFeedKey = key;
    $('feed').innerHTML = s.recent.length
      ? s.recent
          .map(
            (r, i) => `<li class="${r.correct ? 'ok' : 'bad'}${isNew && i === 0 ? ' new' : ''}">
              <span class="who">${esc(r.name)}</span> — ${r.question}-savol: <b>${esc(r.answer)}</b> ${r.correct ? '✅' : '❌'}
              <div class="when">${esc(fmtTime(r.at))}</div></li>`
          )
          .join('')
      : '<li class="muted">Hali javoblar yo\'q</li>';
  }

  // ---------- Savollar ----------
  async function loadQuestions() {
    let d;
    try { d = await api('/api/admin/questions'); } catch (e) { return; }
    questions = d.questions;
    maxVideoMb = d.max_video_mb;
    $('q-count').textContent = '(' + questions.length + ')';
    const list = $('question-list');
    if (!questions.length) {
      list.innerHTML = '<div class="sq"><p class="muted">Hali savol yo\'q. "+ Yangi savol" tugmasini bosing.</p></div>';
      return;
    }
    list.innerHTML = questions
      .map((q, i) => {
        const video = q.video
          ? '🎬 Yuklangan video'
          : q.video_url
          ? '🔗 ' + esc(q.video_url)
          : '⚠️ Video biriktirilmagan';
        return `<div class="qi" data-id="${q.id}">
          <div class="qi-order">
            <button class="icon-btn" data-act="up" ${i === 0 ? 'disabled' : ''} title="Yuqoriga">↑</button>
            <span class="num">${i + 1}</span>
            <button class="icon-btn" data-act="down" ${i === questions.length - 1 ? 'disabled' : ''} title="Pastga">↓</button>
          </div>
          <div class="qi-body">
            <div class="qi-text">${esc(q.text)}</div>
            <div class="qi-video">${video}</div>
            <div class="qi-opts">${q.options
              .map((o, j) => `<span class="${o.is_correct ? 'ok' : ''}">${LETTERS[j] || j + 1}. ${esc(o.text)}${o.is_correct ? ' ✓' : ''}</span>`)
              .join('')}</div>
          </div>
          <div class="qi-actions">
            <button class="btn btn-ghost btn-sm" data-act="edit">✎ Tahrirlash</button>
            <button class="btn btn-danger btn-sm" data-act="del">🗑 O'chirish</button>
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
    if (act === 'del') {
      if (!confirm('Savol va unga berilgan barcha javoblar o\'chiriladi. Davom etasizmi?')) return;
      try {
        await api('/api/admin/questions/' + id, { method: 'DELETE' });
        toast('Savol o\'chirildi');
        loadQuestions();
      } catch (err) { toast(err.message, true); }
      return;
    }
    if (act === 'up' || act === 'down') {
      const ids = questions.map((q) => q.id);
      const j = act === 'up' ? idx - 1 : idx + 1;
      if (j < 0 || j >= ids.length) return;
      [ids[idx], ids[j]] = [ids[j], ids[idx]];
      try {
        await api('/api/admin/questions/reorder', { method: 'POST', body: { ids } });
        loadQuestions();
      } catch (err) { toast(err.message, true); }
    }
  });

  $('add-question').addEventListener('click', () => openEditor(null));

  function optionRow(o) {
    return `<div class="opt-row">
      <span class="ltr"></span>
      <label class="ok" title="To'g'ri javob"><input type="checkbox" class="o-ok" ${o && o.is_correct ? 'checked' : ''} /> to'g'ri</label>
      <input class="o-text" maxlength="500" placeholder="Variant matni" value="${o ? esc(o.text) : ''}" data-id="${o && o.id ? o.id : ''}" />
      <button type="button" class="icon-btn o-del" title="Variantni o'chirish">✕</button>
    </div>`;
  }

  function relabel() {
    document.querySelectorAll('#opt-rows .opt-row').forEach((r, i) => {
      r.querySelector('.ltr').textContent = LETTERS[i] || i + 1;
    });
  }

  function openEditor(q) {
    editorOpen = true;
    const opts = q ? q.options : [null, null, null, null];
    const hasFile = q && q.video;
    openModal(`
      <h3>${q ? 'Savolni tahrirlash' : 'Yangi savol'}</h3>
      <form id="q-form">
        <label class="field"><span>Savol matni</span>
          <textarea id="q-text" maxlength="1000" required placeholder="Savolni yozing...">${q ? esc(q.text) : ''}</textarea></label>

        <div class="field"><span>Video</span>
          ${hasFile ? `<div class="video-preview"><video src="${esc(q.video)}" controls preload="metadata" playsinline></video></div>
            <label class="check-line"><input type="checkbox" id="q-remove-video" /> Joriy videoni o'chirish</label>` : ''}
          <input type="file" id="q-file" accept="video/*" />
          <small class="muted">Kompyuter yoki telefondan video tanlang (maks. ${maxVideoMb} MB). Yangi video tanlansa eskisi almashtiriladi.</small>
          <div class="or">— yoki —</div>
          <input type="url" id="q-url" placeholder="YouTube yoki .mp4 havola (ixtiyoriy)" value="${q && q.video_url ? esc(q.video_url) : ''}" />
        </div>

        <div class="field"><span>Variantlar (to'g'ri javob(lar)ni belgilang)</span></div>
        <div class="opt-rows" id="opt-rows">${opts.map(optionRow).join('')}</div>
        <button type="button" class="btn btn-ghost btn-sm" id="add-opt">+ Variant qo'shish</button>
        <p class="muted small">Bir nechta to'g'ri javob belgilansa, ishtirokchi bir nechta variantni tanlay oladi.</p>

        <div class="upload-progress" id="up-prog" hidden><i></i></div>
        <p class="error" id="q-error"></p>
        <div class="modal-actions">
          <button type="button" class="btn btn-ghost" data-close>Bekor qilish</button>
          <button type="submit" class="btn btn-primary" id="q-save">Saqlash</button>
        </div>
      </form>`);
    relabel();

    $('add-opt').addEventListener('click', () => {
      $('opt-rows').insertAdjacentHTML('beforeend', optionRow(null));
      relabel();
      const inputs = document.querySelectorAll('#opt-rows .o-text');
      inputs[inputs.length - 1].focus();
    });
    $('opt-rows').addEventListener('click', (e) => {
      const del = e.target.closest('.o-del');
      if (!del) return;
      if (document.querySelectorAll('#opt-rows .opt-row').length <= 2) return toast('Kamida 2 ta variant bo\'lishi kerak', true);
      del.closest('.opt-row').remove();
      relabel();
    });
    $('q-form').addEventListener('submit', (e) => {
      e.preventDefault();
      saveQuestion(q);
    });
    setTimeout(() => $('q-text').focus(), 50);
  }

  function saveQuestion(q) {
    const text = $('q-text').value.trim();
    const options = [...document.querySelectorAll('#opt-rows .opt-row')]
      .map((r) => ({
        id: r.querySelector('.o-text').dataset.id || null,
        text: r.querySelector('.o-text').value.trim(),
        is_correct: r.querySelector('.o-ok').checked,
      }))
      .filter((o) => o.text);
    const err = $('q-error');
    err.textContent = '';
    if (!text) return (err.textContent = 'Savol matnini kiriting.');
    if (options.length < 2) return (err.textContent = 'Kamida 2 ta variant kiriting.');
    if (!options.some((o) => o.is_correct)) return (err.textContent = 'Kamida bitta to\'g\'ri javobni belgilang.');

    const file = $('q-file').files[0];
    if (file && file.size > maxVideoMb * 1024 * 1024) return (err.textContent = `Video hajmi ${maxVideoMb} MB dan oshmasligi kerak.`);

    const fd = new FormData();
    fd.append('text', text);
    fd.append('options', JSON.stringify(options));
    fd.append('video_url', $('q-url').value.trim());
    if ($('q-remove-video') && $('q-remove-video').checked) fd.append('remove_video', '1');
    if (file) fd.append('video', file);

    const xhr = new XMLHttpRequest();
    xhr.open(q ? 'PUT' : 'POST', q ? '/api/admin/questions/' + q.id : '/api/admin/questions');
    const prog = $('up-prog');
    const save = $('q-save');
    save.disabled = true;
    if (file) {
      prog.hidden = false;
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          prog.firstElementChild.style.width = Math.round((ev.loaded / ev.total) * 100) + '%';
          save.textContent = 'Yuklanmoqda... ' + Math.round((ev.loaded / ev.total) * 100) + '%';
        }
      };
    }
    xhr.onload = () => {
      save.disabled = false;
      save.textContent = 'Saqlash';
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch (e) { /* ignore */ }
      if (xhr.status === 401) { closeModal(); return showLogin(); }
      if (xhr.status === 413) { err.textContent = 'Video juda katta (server chegarasi). Nginx client_max_body_size ni tekshiring.'; return; }
      if (xhr.status >= 400) { err.textContent = data.error || 'Saqlashda xatolik'; return; }
      closeModal();
      toast('Savol saqlandi ✓');
      loadQuestions();
    };
    xhr.onerror = () => {
      save.disabled = false;
      save.textContent = 'Saqlash';
      err.textContent = 'Tarmoq xatosi. Qayta urinib ko\'ring.';
    };
    xhr.send(fd);
  }

  // ---------- Ishtirokchilar ----------
  async function loadParticipants() {
    let d;
    try { d = await api('/api/admin/participants'); } catch (e) { return; }
    participants = d.participants;
    const done = participants.filter((p) => p.completed).length;
    $('p-cards').innerHTML =
      card('Jami ishtirokchilar', participants.length, true) +
      card('Yakunlaganlar', done) +
      card('Jarayonda', participants.length - done) +
      card('Yulduzchalilar ⭐', participants.filter((p) => p.starred).length) +
      card('G\'oliblar 🎁', participants.filter((p) => p.won_at).length);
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
          <td><b>${esc(p.full_name)}</b>${p.won_at ? '<span class="badge won">🎁 G\'olib</span>' : ''}</td>
          <td><div class="prog"><div class="bar"><i style="width:${pct}%"></i></div><span>${p.answered}/${p.total}</span></div></td>
          <td>${p.correct}</td>
          <td>${p.completed ? '<span class="badge done">Yakunladi</span>' : `<span class="badge prog">${p.answered} ta javob</span>`}</td>
          <td class="hide-sm muted">${esc(fmtTime(p.created_at))}</td>
        </tr>`;
      })
      .join('');
  }

  $('p-search').addEventListener('input', renderParticipants);
  $('p-filter').addEventListener('change', renderParticipants);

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
    try { d = await api('/api/admin/participants/' + id); } catch (e) { return toast(e.message, true); }
    const p = d.participant;
    const qs = d.questions
      .map((q) => {
        const cls = !q.answered ? '' : q.correct ? 'ok' : 'bad';
        const opts = q.options
          .map((o, i) => {
            const c = [o.chosen ? 'chosen' : '', o.is_correct ? 'correct' : ''].join(' ');
            const note = o.chosen && o.is_correct ? '✅ tanladi' : o.chosen ? '❌ tanladi' : o.is_correct ? '✓ to\'g\'ri javob' : '';
            return `<div class="${c}">${LETTERS[i] || i + 1}. ${esc(o.text)}${note ? `<small>${note}</small>` : ''}</div>`;
          })
          .join('');
        return `<div class="pd-q ${cls}"><div class="qt">${q.number}. ${esc(q.text)} ${
          !q.answered ? '<span class="badge prog">Javob berilmagan</span>' : q.correct ? '✅' : '❌'
        }</div><div class="pd-opts">${opts}</div></div>`;
      })
      .join('');
    openModal(`
      <div class="pd-head">
        <div>
          <h3>${esc(p.full_name)} ${p.won_at ? '<span class="badge won">🎁 G\'olib</span>' : ''}</h3>
          <div class="muted small">Javoblar: ${p.answered}/${p.total} · To'g'ri: ${p.correct} · ${p.completed ? 'Yakunladi' : 'Jarayonda'}</div>
        </div>
        <button class="btn ${p.starred ? 'btn-primary' : 'btn-ghost'} btn-sm" id="pd-star">${p.starred ? '⭐ Yulduzchali' : '☆ Yulduzcha qo\'yish'}</button>
      </div>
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

  boot();
})();
