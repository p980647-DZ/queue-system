'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const { BASE, toast, esc, itemsChips, itemsText } = Q;
  const PIN_KEY = 'queue-admin-pin:' + (BASE || '/');
  let pin = '';
  let state = null;
  try { pin = localStorage.getItem(PIN_KEY) || (BASE ? '' : localStorage.getItem('queue-admin-pin')) || ''; } catch (e) {}

  const savePin = (v) => { try { v ? localStorage.setItem(PIN_KEY, v) : localStorage.removeItem(PIN_KEY); if (!BASE) localStorage.removeItem('queue-admin-pin'); } catch (e) {} };

  async function api(path, body) {
    const res = await fetch(BASE + '/api/admin' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-pin': pin },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { pin = ''; savePin(''); showLogin(); throw new Error('密碼錯誤'); }
    if (!res.ok) throw new Error(data.error || '操作失敗');
    return data;
  }

  function showLogin() {
    $('setup').classList.add('hidden');
    $('login').classList.remove('hidden');
    $('panel').classList.add('hidden');
    closeSocket();
  }

  const fmtTime = (ms) => (ms ? new Date(ms).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '');
  const minsSince = (ms) => Math.max(0, Math.floor((Date.now() - ms) / 60000));

  // ----- ticket lists -----
  function row(t, actions) {
    const late = t.status === 'called' && minsSince(t.calledAt) >= state.noShowMinutes;
    const push = (t.hasPush ? '<span title="網頁通知">🔔</span>' : '') + (t.hasDiscord ? '<span title="Discord 私訊">💬</span>' : '') || '<span title="未開啟通知">🔕</span>';
    const info = t.status === 'called'
      ? `<span class="elapsed ${late ? 'late' : ''}">已叫 ${minsSince(t.calledAt)} 分</span>（${fmtTime(t.calledAt)}）`
      : `取號 ${fmtTime(t.createdAt)}`;
    const div = document.createElement('div');
    div.className = 'ticket-row' + (late ? ' late' : '');
    div.innerHTML = `<span class="num">${t.number}</span>
      <span class="info">${push} ${info}<br /><span class="code">驗證碼 ${esc(t.code || '----')}</span></span>
      <span class="actions"></span>
      ${t.items && t.items.length ? `<span class="items">🛍 ${esc(itemsText(t.items))}</span>` : ''}`;
    const box = div.querySelector('.actions');
    actions.forEach(([label, action, cls]) => {
      const b = document.createElement('button');
      b.className = 'btn small ' + (cls || '');
      b.textContent = label;
      b.onclick = () => (action === 'reissue' ? showReissue(t) : act(t, action));
      box.appendChild(b);
    });
    return div;
  }

  function fill(id, tickets, actions) {
    const el = $(id);
    el.innerHTML = '';
    if (!tickets.length) { el.innerHTML = '<p class="muted">無</p>'; return; }
    tickets.forEach((t) => el.appendChild(row(t, actions)));
  }

  function render(s) {
    state = s;
    $('login').classList.add('hidden');
    $('setup').classList.add('hidden');
    $('panel').classList.remove('hidden');
    $('booth-name').textContent = s.boothName;
    $('now-serving').textContent = s.nowServing || '—';
    const current = s.tickets.find((t) => t.number === s.nowServing && t.status === 'called');
    $('now-items').innerHTML = current ? itemsChips(current.items) : '';
    const waiting = s.tickets.filter((t) => t.status === 'waiting');
    $('waiting-count').textContent = waiting.length;
    $('done-count').textContent = s.doneCount;
    $('mpg').textContent = s.minutesPerGroup;
    $('btn-call-next').disabled = waiting.length === 0;
    $('btn-call-next').textContent = waiting.length ? `📣 叫下一號（${waiting[0].number} 號）` : '目前沒有等待的來賓';
    $('paused-msg').classList.toggle('hidden', !s.paused);
    $('btn-pause').textContent = s.paused ? '恢復取號' : '暫停取號';
    $('guest-url').textContent = location.origin + BASE + '/';
    $('poster-link').href = BASE + '/poster';
    $('btn-pin').disabled = s.pinFromEnv;

    fill('list-called', s.tickets.filter((t) => t.status === 'called').sort((a, b) => b.calledAt - a.calledAt), [
      ['✅ 完成', 'done', 'ok'],
      ['🔁 再叫一次', 'call', 'secondary'],
      ['過號', 'skip', 'ghost'],
      ['補發', 'reissue', 'ghost'],
    ]);
    fill('list-waiting', waiting, [['叫這號', 'call', 'secondary'], ['補發', 'reissue', 'ghost']]);
    fill('list-skipped', s.tickets.filter((t) => t.status === 'skipped'), [
      ['排回隊伍', 'requeue', 'secondary'],
      ['叫號', 'call', 'ghost'],
      ['完成', 'done', 'ghost'],
      ['補發', 'reissue', 'ghost'],
    ]);

    // don't overwrite a form the owner is editing
    if (!$('settings').contains(document.activeElement)) {
      $('set-name').value = s.boothName;
      $('set-items').value = (s.items || []).join('\n');
      $('set-items-required').checked = s.itemsRequired;
      $('set-ahead').value = s.notifyAhead;
      $('set-auto-eta').checked = s.autoEta;
      $('set-avg').value = s.avgMinutes;
      $('set-noshow').value = s.noShowMinutes;
      $('set-auto-skip').checked = s.autoSkip;
      $('set-join-mode').value = s.joinMode;
      $('set-rotate').value = s.rotateMinutes;
      $('set-webhook').placeholder = s.discordWebhookSet ? '已設定（要更換才貼上新網址）' : '貼上頻道的 Webhook 網址';
      $('webhook-status').textContent = s.discordWebhookSet ? '✅ 已連上 Discord 頻道' : '尚未設定';
    }
  }
  setInterval(() => { if (state && !$('panel').classList.contains('hidden')) render(state); }, 15000); // keep "已叫 N 分" fresh

  async function load() {
    if (!pin) {
      const st = await fetch(BASE + '/api/admin/status').then((r) => r.json()).catch(() => ({ pinConfigured: true }));
      if (st.error) { document.querySelector('.wrap').innerHTML = `<h1>找不到這個攤位</h1><p class="muted center">請確認網址是否正確。</p>`; return; }
      if (!st.pinConfigured) {
        $('setup').classList.remove('hidden');
        $('login').classList.add('hidden');
        return;
      }
      return showLogin();
    }
    try {
      render(await api('/state'));
      connectLive();
      Q.installCard($('install-card'), '攤主叫號台');
    } catch (e) { if (e.message !== '密碼錯誤') toast(e.message); }
  }

  async function act(t, action) {
    try {
      const r = await api(`/tickets/${encodeURIComponent(t.id)}/${action}`, {});
      if (action === 'call') toast(r.pushed ? `已通知 ${t.number} 號 🔔` : `已叫 ${t.number} 號（對方未開啟通知，請現場喊號）`);
      load();
    } catch (e) { toast(e.message); }
  }

  // ----- full-screen QR overlay -----
  let ovTimer = null;
  function openOverlay(title, sub, url) {
    $('ov-title').textContent = title;
    $('ov-sub').textContent = sub;
    $('ov-qr').innerHTML = Q.qrSvg(url, 8);
    $('overlay').classList.remove('hidden');
  }
  function closeOverlay() {
    clearInterval(ovTimer);
    ovTimer = null;
    $('overlay').classList.add('hidden');
  }
  $('ov-close').onclick = closeOverlay;

  async function showJoinQr() {
    try {
      const j = await api('/join');
      if (j.joinMode !== 'rotating') {
        openOverlay(state.boothName, '付款後掃描 QR code 取號', Q.guestUrl());
        $('ov-count').textContent = '目前是固定 QR code，和海報上的一樣。';
        return;
      }
      openOverlay(state.boothName, '付款後掃描 QR code 取號', Q.guestUrl({ k: j.token }));
      clearInterval(ovTimer);
      ovTimer = setInterval(() => {
        const left = Math.max(0, Math.ceil((j.expiresAt - Date.now()) / 1000));
        $('ov-count').textContent = `QR code 每 ${j.rotateMinutes} 分鐘更換，這組還剩 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
        if (left <= 0) { clearInterval(ovTimer); showJoinQr(); }
      }, 1000);
    } catch (e) { toast(e.message); }
  }
  $('btn-show-qr').onclick = showJoinQr;

  function showReissue(t) {
    clearInterval(ovTimer);
    openOverlay(`補發 ${t.number} 號`, '請來賓用手機掃描，就能找回號碼牌', Q.guestUrl({ t: t.id }));
    $('ov-count').textContent = `驗證碼 ${t.code || ''}${t.items && t.items.length ? '｜' + itemsText(t.items) : ''}`;
  }

  // ----- stats + CSV export -----
  let exportData = null;
  async function loadStats() {
    try {
      exportData = await api('/export');
      renderStats(exportData.tickets);
    } catch (e) { toast(e.message); }
  }
  function bars(entries) {
    const max = Math.max(1, ...entries.map(([, n]) => n));
    return `<div class="bars">${entries.map(([k, n]) => `<div class="bar"><span class="k">${esc(k)}</span><span class="track"><span class="fill" style="width:${(n / max) * 100}%;display:block"></span></span><span class="n">${n}</span></div>`).join('')}</div>`;
  }
  function renderStats(all) {
    const real = all.filter((t) => !t.cancelled);
    const served = real.filter((t) => t.status === 'done').length;
    const waits = real.filter((t) => t.firstCalledAt).map((t) => (t.firstCalledAt - t.createdAt) / 60000);
    const avgWait = waits.length ? Math.round(waits.reduce((a, b) => a + b, 0) / waits.length) : 0;
    const itemTotals = {};
    real.forEach((t) => (t.items || []).forEach((i) => (itemTotals[i.name] = (itemTotals[i.name] || 0) + i.qty)));
    const hours = {};
    real.forEach((t) => { const h = new Date(t.createdAt).getHours(); hours[h] = (hours[h] || 0) + 1; });
    const hourEntries = Object.keys(hours).map(Number).sort((a, b) => a - b).map((h) => [`${String(h).padStart(2, '0')}:00–${String(h + 1).padStart(2, '0')}:00`, hours[h]]);
    $('stats-body').innerHTML = `
      <div class="stat-grid">
        <div><span class="label">取號人數</span><b>${real.length}</b></div>
        <div><span class="label">已完成</span><b>${served}</b></div>
        <div><span class="label">平均等待</span><b>${avgWait} 分</b></div>
        <div><span class="label">取消</span><b>${all.length - real.length}</b></div>
      </div>
      <h3 style="margin:8px 0">服務項目數量</h3>
      ${Object.keys(itemTotals).length ? bars(Object.entries(itemTotals).sort((a, b) => b[1] - a[1])) : '<p class="muted">還沒有資料</p>'}
      <h3 style="margin:8px 0">各時段取號人數</h3>
      ${hourEntries.length ? bars(hourEntries) : '<p class="muted">還沒有資料</p>'}`;
  }
  $('stats').addEventListener('toggle', () => { if ($('stats').open) loadStats(); });
  $('btn-stats').onclick = loadStats;

  const STATUS_TEXT = { waiting: '等待中', called: '已叫號', skipped: '過號', done: '完成' };
  $('btn-csv').onclick = async () => {
    if (!exportData) await loadStats();
    if (!exportData) return;
    const fmt = (ms) => (ms ? new Date(ms).toLocaleString('zh-TW', { hour12: false }) : '');
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['號碼', '驗證碼', '服務項目', '狀態', '取號時間', '叫號時間', '完成時間', '等待分鐘', '有開通知']];
    exportData.tickets.forEach((t) => rows.push([
      t.number, t.code || '', itemsText(t.items), t.cancelled ? '取消' : (STATUS_TEXT[t.status] || t.status),
      fmt(t.createdAt), fmt(t.firstCalledAt), fmt(t.doneAt),
      t.firstCalledAt ? Math.round((t.firstCalledAt - t.createdAt) / 60000) : '', t.hasPush ? '是' : '否',
    ]));
    const csv = '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n'); // BOM so Excel reads Chinese correctly
    const a = document.createElement('a');
    const d = new Date();
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${exportData.boothName}-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  };

  // ----- live updates over WebSocket -----
  let ws = null;
  let retry = 1000;
  function closeSocket() { if (ws) { ws.onclose = null; ws.close(); ws = null; } }
  function connectLive() {
    if (ws && ws.readyState <= 1) return;
    ws = new WebSocket(Q.wsUrl('role=admin&pin=' + encodeURIComponent(pin)));
    ws.onopen = () => { retry = 1000; };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      try { const m = JSON.parse(e.data); if (m.type === 'admin') render(m.data); } catch (err) {}
    };
    ws.onclose = () => { ws = null; if (pin) setTimeout(connectLive, retry); retry = Math.min(retry * 2, 30000); };
  }
  setInterval(() => { if (ws && ws.readyState === 1) ws.send('ping'); }, 50000);
  setInterval(() => { if (pin && (!ws || ws.readyState !== 1)) load(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && pin) load(); });

  // ----- forms -----
  $('setup-form').onsubmit = async (e) => {
    e.preventDefault();
    const a = $('setup-pin').value;
    if (a !== $('setup-pin2').value) return toast('兩次輸入的密碼不一樣');
    const res = await fetch(BASE + '/api/admin/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: a }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { toast(data.error || '設定失敗'); return load(); }
    pin = a;
    savePin(pin);
    toast('密碼設定完成 ✅');
    load();
  };

  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    pin = $('pin').value;
    try {
      await api('/state');
      savePin(pin);
      load();
    } catch (err) { toast(err.message); }
  };

  $('btn-call-next').onclick = async () => {
    const btn = $('btn-call-next');
    btn.disabled = true;
    try {
      const r = await api('/call-next', {});
      const items = itemsText(r.ticket.items);
      toast((r.pushed ? `已通知 ${r.ticket.number} 號 🔔` : `已叫 ${r.ticket.number} 號（未開通知，請現場喊號）`) + (items ? `｜${items}` : ''));
    } catch (e) { toast(e.message); }
    load();
  };

  $('btn-save').onclick = async () => {
    try {
      render(await api('/settings', {
        boothName: $('set-name').value,
        items: $('set-items').value.split('\n'),
        itemsRequired: $('set-items-required').checked,
        notifyAhead: parseInt($('set-ahead').value, 10),
        autoEta: $('set-auto-eta').checked,
        avgMinutes: parseFloat($('set-avg').value),
        noShowMinutes: parseFloat($('set-noshow').value),
        autoSkip: $('set-auto-skip').checked,
        joinMode: $('set-join-mode').value,
        rotateMinutes: parseInt($('set-rotate').value, 10),
        ...($('set-webhook').value.trim() ? { discordWebhook: $('set-webhook').value.trim() } : {}),
      }));
      $('set-webhook').value = '';
      document.activeElement.blur();
      toast('已儲存');
    } catch (e) { toast(e.message); }
  };

  $('btn-webhook-test').onclick = async () => {
    try { await api('/discord-test', {}); toast('已傳送測試訊息到 Discord 頻道'); } catch (e) { toast(e.message); }
  };
  $('btn-webhook-clear').onclick = async () => {
    if (!confirm('確定要取消 Discord 頻道公告嗎？')) return;
    try { render(await api('/settings', { discordWebhook: '' })); toast('已取消頻道公告'); } catch (e) { toast(e.message); }
  };

  $('btn-pause').onclick = async () => {
    try { render(await api('/settings', { paused: !state.paused })); } catch (e) { toast(e.message); }
  };

  $('btn-pin').onclick = async () => {
    const np = $('set-pin').value;
    if (np.length < 4) return toast('密碼至少 4 個字元');
    try {
      await api('/settings', { newPin: np });
      pin = np;
      savePin(pin);
      $('set-pin').value = '';
      closeSocket();
      connectLive();
      toast('密碼已更新');
    } catch (e) { toast(e.message); }
  };

  $('btn-reset').onclick = async () => {
    if (!confirm('確定要清空所有號碼並從 1 號重新開始嗎？統計資料也會一起清空，此動作無法復原。')) return;
    try { render(await api('/reset', {})); exportData = null; toast('已重置'); } catch (e) { toast(e.message); }
  };

  $('btn-logout').onclick = () => {
    pin = '';
    savePin('');
    showLogin();
  };

  load();
})();
