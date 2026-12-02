'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const { BASE, toast, esc, itemsChips, itemsText } = Q;
  const PIN_KEY = 'queue-admin-pin:' + (BASE || '/');
  let pin = '';
  let state = null;
  const ONBOARD_KEY = 'queue-onboard:' + (BASE || '/'); // set when a new owner just created their password
  const APP_COACH_KEY = 'queue-app-coach:' + (BASE || '/'); // next tip after settings: put the screen on the home screen

  // LINE opens pages with openExternalBrowser=1 in the phone's real browser,
  // where Discord sign-in, notifications and "add to home screen" all work.
  if (Q.inAppBrowser() === 'LINE' && !new URLSearchParams(location.search).has('openExternalBrowser')) {
    location.replace(Q.externalUrl());
    return;
  }
  try { pin = localStorage.getItem(PIN_KEY) || (BASE ? '' : localStorage.getItem('queue-admin-pin')) || ''; } catch (e) {}

  const savePin = (v) => { try { v ? localStorage.setItem(PIN_KEY, v) : localStorage.removeItem(PIN_KEY); if (!BASE) localStorage.removeItem('queue-admin-pin'); } catch (e) {} };

  const DOWN_TEXT = '⚠️ 網路中斷，重新連線中…（現在叫號，來賓可能收不到）';
  async function api(path, body) {
    let res;
    try {
      res = await fetch(BASE + '/api/admin' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json', 'x-admin-pin': pin },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      Q.connStatus(false, DOWN_TEXT);
      throw new Error('網路中斷，請確認手機網路後再試一次');
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { pin = ''; savePin(''); showLogin(); throw new Error('密碼錯誤'); }
    if (!res.ok) throw new Error(data.error || '操作失敗');
    return data;
  }

  function showLogin() {
    $('setup').classList.add('hidden');
    $('login').classList.remove('hidden');
    $('panel').classList.add('hidden');
    $('btn-settings').classList.add('hidden');
    $('coach').classList.add('hidden');
    closeSettings();
    $('action-bar').classList.add('hidden');
    document.body.classList.remove('has-bar');
    closeSocket();
  }

  const fmtTime = (ms) => (ms ? new Date(ms).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' }) : '');
  const minsSince = (ms) => Math.max(0, Math.floor((Date.now() - ms) / 60000));
  const elapsedText = (ms) => { const m = minsSince(ms); return m >= 120 ? `已叫超過 ${Math.floor(m / 60)} 小時` : `已叫 ${m} 分`; };

  // ----- ticket lists -----
  const pushIcons = (t) =>
    (t.hasPush ? '<span title="網頁通知">🔔</span>' : '') + (t.hasDiscord ? '<span title="Discord 私訊">💬</span>' : '') || '<span title="未開啟通知，請現場喊號">🔕</span>';

  function button(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + cls;
    b.textContent = label;
    b.onclick = onClick;
    return b;
  }

  /** A called guest: big card, purchased items in large type. */
  function calledCard(t) {
    const late = minsSince(t.calledAt) >= state.noShowMinutes;
    const div = document.createElement('div');
    div.className = 'now-card' + (late ? ' late' : '');
    div.innerHTML = `<div class="top">
        <span class="n">${t.number}</span>
        <span class="meta">${pushIcons(t)} <span class="elapsed">${elapsedText(t.calledAt)}</span>（${fmtTime(t.calledAt)}）<br />驗證碼 ${esc(t.code || '----')}</span>
      </div>
      <div class="items">${t.items && t.items.length ? '🛍 ' + esc(itemsText(t.items)) : '<span class="muted">（沒有選擇項目）</span>'}</div>
      <div class="acts"></div>`;
    const acts = div.querySelector('.acts');
    acts.appendChild(button('✅ 完成', 'ok wide', () => act(t, 'done')));
    acts.appendChild(button('🔁 再叫', 'secondary small', () => act(t, 'call')));
    acts.appendChild(button('過號', 'ghost small', () => act(t, 'skip')));
    acts.appendChild(button('補發', 'ghost small', () => showReissue(t)));
    return div;
  }

  /** Waiting / skipped guest: one compact row. */
  function queueRow(t, actions) {
    const div = document.createElement('div');
    div.className = 'q-row';
    div.innerHTML = `<span class="n">${t.number}</span>
      <span class="body"><span class="items">${t.items && t.items.length ? esc(itemsText(t.items)) : '<span class="muted">（沒有選擇項目）</span>'}</span>
      <br /><span class="sub">${pushIcons(t)} 取號 ${fmtTime(t.createdAt)} · 驗證碼 ${esc(t.code || '----')}</span></span>
      <span class="acts"></span>`;
    const box = div.querySelector('.acts');
    actions.forEach(([label, cls, fn]) => box.appendChild(button(label, 'small ' + cls, () => fn(t))));
    return div;
  }

  function fill(id, list, make, emptyText) {
    const el = $(id);
    el.innerHTML = '';
    if (!list.length) { el.innerHTML = `<p class="empty">${emptyText || '無'}</p>`; return; }
    list.forEach((t) => el.appendChild(make(t)));
  }

  function setLogo(img, url) {
    if (url) { if (img.getAttribute('src') !== url) img.src = url; img.classList.remove('hidden'); }
    else img.classList.add('hidden');
  }

  function renderLook(s) {
    Q.applyTheme(s.themeColor);
    setLogo($('a-logo'), s.logo);
    setLogo($('logo-preview'), s.logo);
    $('logo-ph').classList.toggle('hidden', Boolean(s.logo));
    $('btn-logo-remove').classList.toggle('hidden', !s.logo);
    const current = (s.themeColor || '').toLowerCase();
    const isPreset = Q.PALETTE.some(([, hex]) => hex === current);
    $('swatches').innerHTML = Q.PALETTE.map(([name, hex]) =>
      `<button type="button" class="swatch ${hex === current ? 'on' : ''}" style="background:${hex}" data-color="${hex}" title="${name}" aria-label="主題色：${name}"></button>`
    ).join('') + `<label class="swatch custom ${isPreset ? '' : 'on'}" title="自訂顏色" aria-label="自訂主題色"><input type="color" id="custom-color" value="${current || '#ee6f57'}" /></label>`;
  }

  // ----- Discord: the owner connects their own server -----
  let dcChannelsFor = null;
  function renderDiscord(s) {
    const dcOn = Boolean(s.discordChannel);
    const own = s.discordGuildConnected;
    let status;
    if (own && dcOn) status = `✅ 已連接你的伺服器「${s.discordGuildName}」，叫號頻道 #${s.discordChannel}`;
    else if (own) status = `已連接你的伺服器「${s.discordGuildName}」，請在下面選擇叫號用的頻道`;
    else if (s.discordSource === 'platform' && dcOn) status = `✅ 使用平台的 Discord：#${s.discordChannel}（由平台管理者設定）`;
    else if (s.discordCanConnect) status = '尚未設定。有自己的 Discord 伺服器的話，按下面的按鈕連接。';
    else status = '平台還沒開通 Discord 功能，需要的話請聯絡平台管理者。';
    $('dc-status').textContent = status;
    $('dc-own').classList.toggle('hidden', !own);
    $('btn-dc-connect').classList.toggle('hidden', !s.discordCanConnect);
    $('btn-dc-connect').textContent = own ? '換成其他伺服器' : '連接我的 Discord 伺服器';
    $('btn-dc-connect').classList.toggle('secondary', Boolean(own));
    $('btn-dc-create').textContent = `建立新頻道「${s.boothName}」`;
    $('btn-webhook-test').classList.toggle('hidden', !dcOn && !s.discordWebhookSet);
    $('dc-open').classList.toggle('hidden', !s.discordChannelUrl);
    if (s.discordChannelUrl) $('dc-open').href = s.discordChannelUrl;
    if (own && dcChannelsFor !== s.discordGuildName + '|' + (s.discordChannel || '')) loadDcChannels(s);
  }
  async function loadDcChannels(s) {
    dcChannelsFor = s.discordGuildName + '|' + (s.discordChannel || '');
    try {
      const { channels } = await api('/discord/channels');
      $('dc-channel').innerHTML = `<option value="">（請選擇頻道）</option>` +
        channels.map((c) => `<option value="${esc(c.id)}" ${c.name === s.discordChannel ? 'selected' : ''}>#${esc(c.name)}</option>`).join('');
    } catch (e) {
      $('dc-channel').innerHTML = '<option value="">讀不到頻道</option>';
      $('dc-status').textContent = '⚠️ ' + e.message;
      dcChannelsFor = null; // try again on the next refresh
    }
  }

  function render(s) {
    state = s;
    $('login').classList.add('hidden');
    $('setup').classList.add('hidden');
    $('panel').classList.remove('hidden');
    $('btn-settings').classList.remove('hidden');
    showCoach();
    $('action-bar').classList.remove('hidden');
    document.body.classList.add('has-bar');
    renderLook(s);
    renderLottery(s);
    $('booth-name').textContent = s.boothName;
    document.title = `${s.boothName} 叫號台`;
    $('now-serving').textContent = s.nowServing || '—';
    const current = s.tickets.find((t) => t.number === s.nowServing && t.status === 'called');
    $('now-items').innerHTML = current ? itemsChips(current.items) : '';
    const waiting = s.tickets.filter((t) => t.status === 'waiting');
    const called = s.tickets.filter((t) => t.status === 'called').sort((a, b) => b.calledAt - a.calledAt);
    const skipped = s.tickets.filter((t) => t.status === 'skipped');
    $('waiting-count').textContent = waiting.length;
    $('called-count').textContent = called.length;
    $('done-count').textContent = s.doneCount;
    $('mpg').textContent = s.minutesPerGroup;
    $('btn-call-next').disabled = waiting.length === 0;
    $('btn-call-next').textContent = waiting.length ? `📣 叫下一號（${waiting[0].number} 號）` : '目前沒有等待的來賓';
    $('paused-msg').classList.toggle('hidden', !s.paused);
    $('btn-pause').textContent = s.paused ? '恢復取號' : '暫停取號';
    $('guest-url').textContent = location.origin + BASE + '/';
    $('poster-link').href = BASE + '/poster';
    $('btn-pin').disabled = s.pinFromEnv;

    renderDiscord(s);

    fill('list-called', called, calledCard, '目前沒有處理中的來賓。按下方「叫下一號」開始。');
    fill('list-waiting', waiting, (t) => queueRow(t, [['叫這號', 'secondary', (x) => act(x, 'call')], ['補發', 'ghost', showReissue]]), '目前沒有人在等待');
    fill('list-skipped', skipped, (t) => queueRow(t, [
      ['排回隊伍', 'secondary', (x) => act(x, 'requeue')],
      ['叫號', 'ghost', (x) => act(x, 'call')],
      ['完成', 'ghost', (x) => act(x, 'done')],
    ]), '無');
    $('skipped-card').classList.toggle('hidden', !skipped.length);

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
      Q.installCard($('install-card'), '攤主叫號');
    } catch (e) { if (e.message !== '密碼錯誤') toast(e.message); }
  }

  const UNDO_TEXT = { done: '已完成', skip: '已過號', requeue: '已排回隊伍' };

  function calledFlash(t, pushed) {
    Q.haptic([20, 40, 20]);
    const items = itemsText(t.items);
    Q.flash(`${t.number} 號`, pushed ? '已叫號，已通知來賓 🔔' : '已叫號（未開通知，請現場喊號）', items);
  }

  async function act(t, action) {
    const before = t.status;
    Q.haptic();
    try {
      const r = await api(`/tickets/${encodeURIComponent(t.id)}/${action}`, {});
      if (action === 'call') calledFlash(r.ticket, r.pushed);
      if (UNDO_TEXT[action]) {
        Q.undoBar(`${t.number} 號${UNDO_TEXT[action]}`, async () => {
          try {
            await api(`/tickets/${encodeURIComponent(t.id)}/restore`, { status: before });
            toast(`已復原 ${t.number} 號`);
            load();
          } catch (e) { toast(e.message); }
        });
      }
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
      viewing = null;
      renderStats(exportData.tickets);
    } catch (e) { toast(e.message); }
    loadHistory();
  }

  // ----- history: saved automatically before each reset -----
  let viewing = null; // history entry being viewed instead of today
  const fmtDay = (ms) => new Date(ms).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  async function loadHistory() {
    try {
      const { history } = await api('/history');
      $('history').innerHTML = history.length
        ? history.map((h) => `<div class="hist-row" data-id="${esc(h.id)}">
            <div class="tx"><b>${fmtDay(h.firstAt || h.at)} – ${fmtDay(h.at)}</b><div class="muted" style="font-size:0.9rem">取號 ${h.count} 組 · 完成 ${h.served} 組</div></div>
            <button type="button" class="btn small secondary" data-h="view">查看</button>
            <button type="button" class="btn small ghost" data-h="csv">下載</button>
            <button type="button" class="btn small ghost" data-h="del" aria-label="刪除" style="color:var(--danger)">✕</button>
          </div>`).join('')
        : '<p class="muted">還沒有紀錄。</p>';
    } catch (e) { $('history').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  }
  $('history').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-h]');
    if (!b) return;
    const id = b.closest('.hist-row').dataset.id;
    try {
      if (b.dataset.h === 'del') {
        if (!confirm('確定要刪除這筆歷史紀錄嗎？')) return;
        await api(`/history/${id}/delete`, {});
        return loadHistory();
      }
      const h = await api(`/history/${id}`);
      if (b.dataset.h === 'csv') return downloadCsv(h, h.firstAt || h.exportedAt);
      viewing = h;
      renderStats(h.tickets);
      $('stats-body').insertAdjacentHTML('afterbegin', `<p style="margin:0 0 10px;font-weight:700">📅 ${fmtDay(h.firstAt || h.exportedAt)} – ${fmtDay(h.exportedAt)} 的統計　<button type="button" class="btn small ghost" id="btn-today">回到今天</button></p>`);
      $('btn-today').onclick = loadStats;
      $('stats-body').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) { toast(err.message); }
  });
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
    if (viewing) return downloadCsv(viewing, viewing.firstAt || viewing.exportedAt);
    if (!exportData) await loadStats();
    if (!exportData) return;
    downloadCsv(exportData, Date.now());
  };
  function downloadCsv(data, dateMs) {
    const fmt = (ms) => (ms ? new Date(ms).toLocaleString('zh-TW', { hour12: false }) : '');
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['號碼', '驗證碼', '服務項目', '狀態', '取號時間', '叫號時間', '完成時間', '等待分鐘', '有開通知']];
    data.tickets.forEach((t) => rows.push([
      t.number, t.code || '', itemsText(t.items), t.cancelled ? '取消' : (STATUS_TEXT[t.status] || t.status),
      fmt(t.createdAt), fmt(t.firstCalledAt), fmt(t.doneAt),
      t.firstCalledAt ? Math.round((t.firstCalledAt - t.createdAt) / 60000) : '', t.hasPush ? '是' : '否',
    ]));
    const csv = '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n'); // BOM so Excel reads Chinese correctly
    const a = document.createElement('a');
    const d = new Date(dateMs);
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${data.boothName}-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ----- live updates over WebSocket -----
  let ws = null;
  let retry = 1000;
  function closeSocket() { if (ws) { ws.onclose = null; ws.close(); ws = null; } }
  function connectLive() {
    if (ws && ws.readyState <= 1) return;
    ws = new WebSocket(Q.wsUrl('role=admin&pin=' + encodeURIComponent(pin)));
    ws.onopen = () => { retry = 1000; Q.connStatus(true); };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      try { const m = JSON.parse(e.data); if (m.type === 'admin') render(m.data); } catch (err) {}
    };
    ws.onclose = () => {
      ws = null;
      if (!pin) return;
      Q.connStatus(false, DOWN_TEXT);
      setTimeout(connectLive, retry);
      retry = Math.min(retry * 2, 30000);
    };
  }
  setInterval(() => { if (ws && ws.readyState === 1) ws.send('ping'); }, 50000);
  window.addEventListener('offline', () => { if (pin) Q.connStatus(false, '⚠️ 手機沒有網路，叫號暫時無法送出'); });
  window.addEventListener('online', () => { if (pin) { load(); } });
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
    try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (err) {}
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
    Q.haptic();
    try {
      const r = await api('/call-next', {});
      calledFlash(r.ticket, r.pushed);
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
      }));
      document.activeElement.blur();
      toast('已儲存');
    } catch (e) { toast(e.message); }
  };

  // ----- booth look: theme colour + logo (saved right away) -----
  async function saveLook(body, done) {
    try { render(await api('/settings', body)); toast(done); } catch (e) { toast(e.message); }
  }
  $('swatches').addEventListener('click', (e) => {
    const b = e.target.closest('[data-color]');
    if (b) { Q.applyTheme(b.dataset.color); saveLook({ themeColor: b.dataset.color }, '主題色已更新'); }
  });
  $('swatches').addEventListener('change', (e) => {
    if (e.target.id === 'custom-color') { Q.applyTheme(e.target.value); saveLook({ themeColor: e.target.value }, '主題色已更新'); }
  });
  $('logo-file').onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const dataUrl = await Q.resizeImage(file, 384);
      await saveLook({ logo: dataUrl }, 'Logo 已更新');
    } catch (err) { toast(err.message); }
  };
  $('btn-logo-remove').onclick = () => {
    if (confirm('確定要移除 Logo 嗎？')) saveLook({ logo: null }, '已移除 Logo');
  };

  $('btn-dc-connect').onclick = async () => {
    if (Q.needRealBrowser('連接 Discord 伺服器')) return;
    try { location.href = (await api('/discord/connect', {})).url; } catch (e) { toast(e.message); }
  };
  $('dc-channel').onchange = async () => {
    if (!$('dc-channel').value) return;
    try { render(await api('/discord/channel', { channelId: $('dc-channel').value })); toast('已設定叫號頻道'); } catch (e) { toast(e.message); }
  };
  $('btn-dc-create').onclick = async () => {
    try { dcChannelsFor = null; render(await api('/discord/create-channel', { name: state.boothName })); toast('已建立頻道並設為叫號頻道'); } catch (e) { toast(e.message); }
  };
  $('btn-dc-disconnect').onclick = async () => {
    if (!confirm('確定要中斷 Discord 連接嗎？來賓就不能再用 Discord 收叫號通知。（機器人還會留在你的伺服器，需要的話可以在 Discord 把它移除）')) return;
    try { dcChannelsFor = null; render(await api('/discord/disconnect', {})); toast('已中斷 Discord 連接'); } catch (e) { toast(e.message); }
  };
  // back from Discord after adding the bot
  {
    const q = new URLSearchParams(location.search);
    const r = q.get('discord');
    if (r) {
      history.replaceState(null, '', location.pathname);
      const why = (q.get('why') || '').split('-')[0];
      const WHY = {
        secret: 'Discord 拒絕了這次連接：平台的 Client Secret 或 Application ID 不正確。請平台管理者重新存入 DISCORD_CLIENT_SECRET 後再試。',
        grant: '授權碼無效：平台的 Redirect 網址可能沒有存好，或停留太久。請平台管理者確認 Redirect 網址，再試一次。',
        guild: 'Discord 沒有回傳你選的伺服器。請再試一次，並確認在 Discord 畫面選了伺服器、你有那個伺服器的「管理伺服器」權限。',
      };
      const msg = r === 'connected' ? '已連接你的 Discord 伺服器 ✅ 請選擇叫號用的頻道'
        : r === 'cancel' ? '你取消了 Discord 授權'
        : (WHY[why] || `連接失敗，請再試一次${q.get('why') ? `（代碼 ${q.get('why')}）` : ''}`);
      setTimeout(() => {
        if (r === 'fail') { openSettings(); $('dc-status').textContent = '⚠️ ' + msg; $('dc-section').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
        toast(msg);
        if (r === 'connected') { openSettings(); $('dc-section').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      }, 700);
    }
  }

  $('btn-webhook-test').onclick = async () => {
    try { await api('/discord-test', {}); toast('已傳送測試訊息到 Discord 頻道'); } catch (e) { toast(e.message); }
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
    if (!confirm('確定要清空所有號碼並從 1 號重新開始嗎？目前的資料會自動保存到「今日統計 → 歷史紀錄」。')) return;
    try { render(await api('/reset', {})); exportData = null; toast('已清空，資料已保存到歷史紀錄'); if ($('stats').open) loadStats(); } catch (e) { toast(e.message); }
  };

  $('btn-logout').onclick = () => {
    pin = '';
    savePin('');
    showLogin();
  };

  Q.springPress();

  // ----- 🎁 抽獎 -----
  const LOT_KEY = 'queue-lottery:' + (BASE || '/');
  function lotForm() {
    return { prize: $('lot-prize').value.trim(), scope: $('lot-scope').value.startsWith('item:') ? 'item' : $('lot-scope').value, item: $('lot-scope').value.startsWith('item:') ? $('lot-scope').value.slice(5) : '', claimMinutes: Number($('lot-minutes').value) || 10 };
  }
  let lotItemsKey = '';
  function renderLottery(s) {
    // "只抽有買…" options follow the booth's service items
    const key = (s.items || []).join('\n');
    if (key !== lotItemsKey) {
      lotItemsKey = key;
      const cur = $('lot-scope').value;
      $('lot-scope').innerHTML = '<option value="all">今天所有來賓</option><option value="done">只抽已完成服務的</option>'
        + (s.items || []).map((i) => `<option value="item:${esc(i)}">只抽有買「${esc(i)}」的</option>`).join('');
      if ([...$('lot-scope').options].some((o) => o.value === cur)) $('lot-scope').value = cur;
    }
    const draws = s.draws || [];
    const now = Date.now();
    $('lot-list').innerHTML = draws.length ? '<h3 style="margin:14px 0 4px">中獎紀錄</h3>' + draws.map((d) => {
      const left = d.deadline - now;
      let status, acts = '';
      if (d.status === 'claimed') { status = `✅ 已領取（${fmtTime(d.claimedAt)}）`; acts = `<button type="button" class="btn small ghost" data-lot="unclaim" data-id="${esc(d.id)}">取消領取</button>`; }
      else if (d.status === 'forfeited') status = '⌛ 沒來領，已重抽';
      else {
        status = left > 0 ? `等待領獎，還有 ${Math.ceil(left / 60000)} 分鐘` : '<b style="color:var(--danger)">已超過領獎時間</b>';
        if (d.recalls) status += ` · 已再次叫號 ${d.recalls} 次（${fmtTime(d.recalledAt)}）`;
        acts = `<button type="button" class="btn small" data-lot="claim" data-id="${esc(d.id)}">已領獎</button>`
          + `<button type="button" class="btn small ghost" data-lot="recall" data-id="${esc(d.id)}">📣 再次叫號</button>`
          + `<button type="button" class="btn small secondary" data-lot="redraw" data-id="${esc(d.id)}" ${left > 0 ? 'disabled' : ''}>重抽</button>`;
      }
      return `<div class="lot-row ${d.status}"><span class="n">${d.number}</span><div class="tx"><b>${esc(d.prize)}</b>
        <div class="muted">${fmtTime(d.at)} 抽出 · 驗證碼 <b>${esc(d.code || '')}</b>${d.items && d.items.length ? ' · ' + esc(itemsText(d.items)) : ''}</div>
        <div class="muted">${status}</div></div><div class="acts">${acts}</div></div>`;
    }).join('') : '';
  }
  async function lotPreview() {
    try {
      const { count } = await api('/lottery/preview', lotForm());
      $('lot-count').textContent = count ? `目前符合資格：${count} 人` : '目前沒有符合資格的來賓';
    } catch (e) { $('lot-count').textContent = ''; }
  }
  ['lot-scope'].forEach((id) => $(id).addEventListener('change', lotPreview));
  $('lottery').addEventListener('toggle', () => { if ($('lottery').open) lotPreview(); });
  try { const saved = JSON.parse(localStorage.getItem(LOT_KEY) || 'null'); if (saved) { $('lot-prize').value = saved.prize || ''; $('lot-minutes').value = saved.claimMinutes || 10; } } catch (e) {}

  /** Rolling numbers that slow down and land on the winner. */
  function rollTo(result) {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const el = $('draw-num');
    const nums = result.sample && result.sample.length ? result.sample : [result.draw.number];
    $('draw-title').textContent = '🎁 ' + result.draw.prize;
    $('draw-sub').textContent = `從 ${result.draw.poolSize} 位來賓中抽出…`;
    $('draw-close').classList.add('hidden');
    el.classList.remove('win');
    $('draw-ov').classList.remove('hidden');
    return new Promise((resolve) => {
      if (reduce) return resolve();
      let i = 0;
      let delay = 50;
      const tick = () => {
        el.textContent = nums[i++ % nums.length];
        delay *= 1.09;
        if (delay > 420) return resolve();
        setTimeout(tick, delay);
      };
      tick();
    }).then(() => {
      const d = result.draw;
      el.textContent = d.number;
      el.classList.add('win');
      Q.haptic([30, 60, 30, 60, 120]);
      $('draw-sub').innerHTML = `🎉 恭喜 <b>${d.number} 號</b>！<br />驗證碼 <b>${esc(d.code || '')}</b>${d.items && d.items.length ? '｜' + esc(itemsText(d.items)) : ''}<br />`
        + (result.pushed ? '已通知中獎來賓 🔔' : '這位來賓沒有開通知，請現場喊號')
        + `<br /><span style="font-size:0.85rem">${d.claimMinutes} 分鐘內沒來領，可以在中獎紀錄按「重抽」</span>`;
      $('draw-close').classList.remove('hidden');
      $('draw-close').focus();
    });
  }
  $('draw-close').onclick = () => $('draw-ov').classList.add('hidden');

  $('btn-draw').onclick = async () => {
    const f = lotForm();
    if (!f.prize) { toast('請先輸入獎品'); $('lot-prize').focus(); return; }
    try { localStorage.setItem(LOT_KEY, JSON.stringify({ prize: f.prize, claimMinutes: f.claimMinutes })); } catch (e) {}
    const btn = $('btn-draw');
    btn.disabled = true;
    try {
      const r = await api('/lottery/draw', f);
      await rollTo(r);
      lotPreview();
    } catch (e) { toast(e.message); }
    btn.disabled = false;
  };
  $('lot-list').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-lot]');
    if (!b || b.disabled) return;
    const act = b.dataset.lot;
    try {
      if (act === 'redraw') {
        const r = await api(`/lottery/${b.dataset.id}/redraw`, {});
        await rollTo(r);
        lotPreview();
        return;
      }
      if (act === 'recall') {
        b.disabled = true;
        const r = await api(`/lottery/${b.dataset.id}/recall`, {});
        render(await api('/state'));
        toast(r.pushed ? `📣 已再次通知 ${r.draw.number} 號` : `${r.draw.number} 號沒有開通知，請現場喊號`);
        return;
      }
      render((await api(`/lottery/${b.dataset.id}/${act}`, {}), await api('/state')));
      toast(act === 'claim' ? '已標記領獎 ✅' : '已取消領取');
    } catch (err) { toast(err.message); }
  });
  setInterval(() => { if (state && $('lottery').open) renderLottery(state); }, 30000); // keep the countdown fresh

  // ----- 🩺 開攤前檢查 -----
  const CHECK_ICON = { ok: '✅', warn: '⚠️', bad: '❌', info: 'ℹ️', run: '⏳' };
  function checkRow(id, level, title, detail, extra) {
    let li = document.getElementById('chk-' + id);
    if (!li) { li = document.createElement('li'); li.id = 'chk-' + id; $('check-list').appendChild(li); }
    li.innerHTML = `<span class="ic">${CHECK_ICON[level]}</span><div class="tx"><b>${esc(title)}</b>${detail ? `<span>${detail}</span>` : ''}${extra || ''}</div>`;
    return li;
  }
  const pushOk = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  function b64ToBytes(base64) {
    const raw = atob((base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  async function testPush() {
    checkRow('push', 'run', '推播通知', '傳送中…');
    try {
      if ((await Notification.requestPermission()) !== 'granted') throw new Error('沒有允許通知，請到手機設定允許這個網站的通知');
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const cfg = await fetch(BASE + '/api/config').then((r) => r.json());
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.vapidPublicKey) }));
      await api('/push-test', { subscription: sub.toJSON() });
      checkRow('push', 'ok', '推播通知', '已送出測試通知。手機有跳出「推播測試成功」就代表來賓也收得到；沒有的話，請確認手機沒有開「專注模式」或「勿擾模式」。');
    } catch (e) {
      checkRow('push', 'bad', '推播通知', esc(e.message));
    }
  }
  async function runCheck() {
    const btn = $('btn-check');
    btn.disabled = true;
    $('check-list').innerHTML = '';
    // 1. network + server
    checkRow('net', 'run', '網路連線', '檢查中…');
    const t0 = performance.now();
    let s = null;
    try {
      s = await api('/state');
      render(s);
      const ms = Math.round(performance.now() - t0);
      if (ms < 1500) checkRow('net', 'ok', '網路連線', `正常（回應 ${ms} 毫秒）`);
      else checkRow('net', 'warn', '網路連線', `比較慢（回應 ${(ms / 1000).toFixed(1)} 秒）。現場訊號不好時，可以換位置、關掉 Wi-Fi 改用行動網路，或開關一次飛航模式。`);
    } catch (e) {
      checkRow('net', 'bad', '網路連線', '連不到伺服器，請確認手機有網路，再按一次檢查。');
      btn.disabled = false;
      return;
    }
    // 2. live updates
    if (ws && ws.readyState === 1) checkRow('live', 'ok', '即時更新', '已連線，來賓取號時畫面會自動更新');
    else checkRow('live', 'bad', '即時更新', '沒有連上，畫面不會自動更新。請重新整理頁面後再檢查一次。');
    // 3. queue open?
    if (s.paused) checkRow('open', 'warn', '取號狀態', '目前<b>暫停取號</b>，來賓無法取號。開攤時請到 ⚙️ 設定按「恢復取號」。');
    else checkRow('open', 'ok', '取號狀態', s.joinMode === 'rotating' ? `開放中（現場動態 QR code，每 ${s.rotateMinutes} 分鐘更換）` : '開放中（固定 QR code，掃海報就能取號）');
    // 4. items
    if (!(s.items || []).length) checkRow('items', 'warn', '服務項目', '還沒有設定服務項目，來賓取號時不能選擇買了什麼。到 ⚙️ 設定新增。');
    else checkRow('items', 'ok', '服務項目', esc(s.items.join('、')));
    // 5. numbers left over from last time
    const old = s.tickets.filter((t) => Date.now() - t.createdAt > 6 * 3600000);
    if (old.length) checkRow('old', 'warn', '上次的號碼', `隊伍裡有 ${old.length} 組超過 6 小時前取的號碼，可能是上次活動留下的。建議到 ⚙️ 設定按「清空所有號碼」（資料會自動保存到歷史紀錄）。`);
    else if (s.nextNumber > 1) checkRow('old', 'info', '號碼', `目前已發到 ${s.nextNumber - 1} 號。想從 1 號開始，可以到 ⚙️ 設定清空。`);
    else checkRow('old', 'ok', '號碼', '會從 1 號開始');
    // 6. push to this phone
    if (!pushOk) {
      const iosHint = Q.isIOS && !Q.isStandalone();
      checkRow('push', 'info', '推播通知', iosHint
        ? 'iPhone 要把叫號台「加入主畫面」，從主畫面打開後才能在這裡測試推播。這只影響測試，來賓那邊不受影響。'
        : '這個瀏覽器不能測試推播，來賓那邊不受影響。');
    } else {
      checkRow('push', 'info', '推播通知', '按下面的按鈕，傳一則測試通知到這支手機。', '<div><button type="button" class="btn small secondary" id="btn-push-test" style="margin-top:8px">傳送測試通知</button></div>');
      $('btn-push-test').onclick = testPush;
    }
    // 7. Discord
    if (s.discordReady) {
      checkRow('dc', 'run', 'Discord', '傳送測試訊息中…');
      try {
        await api('/discord-test', {});
        checkRow('dc', 'ok', 'Discord', `已傳送測試訊息到 #${esc(s.discordChannel || '')}，請打開 Discord 確認有收到。`);
      } catch (e) {
        checkRow('dc', 'bad', 'Discord', esc(e.message));
      }
    } else if (s.discordCanConnect) {
      checkRow('dc', 'info', 'Discord（選用）', s.discordGuildConnected ? '已連接伺服器，但還沒選叫號頻道。到 ⚙️ 設定選擇頻道。' : '還沒連接。想讓來賓用 Discord 收通知，到 ⚙️ 設定按「連接我的 Discord 伺服器」。');
    }
    // 8. phone tips
    checkRow('tips', 'info', '現場小提醒', '叫號手機接上行動電源、關閉省電模式；海報印好或截圖放在攤位上。');
    btn.disabled = false;
    btn.textContent = '重新檢查';
  }
  $('btn-check').onclick = runCheck;

  // ----- 🔔 update notes -----
  // ----- settings sheet (⚙️ top right) -----
  function openSettings() {
    $('settings-sheet').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    finishOnboarding();
  }
  function closeSettings() {
    const wasOpen = !$('settings-sheet').classList.contains('hidden');
    $('settings-sheet').classList.add('hidden');
    document.body.style.overflow = '';
    if (wasOpen) showAppCoach();
  }
  $('btn-settings').onclick = openSettings;
  $('settings-close').onclick = closeSettings;
  $('settings-sheet').addEventListener('click', (e) => { if (e.target.id === 'settings-sheet') closeSettings(); });

  // ----- first time: blink ⚙️ and tell the new owner what to set up -----
  const onboarding = () => { try { return localStorage.getItem(ONBOARD_KEY) === '1'; } catch (e) { return false; } };
  let coachDismissed = false;
  function showCoach() {
    const on = onboarding();
    $('btn-settings').classList.toggle('blink', on);
    $('coach').classList.toggle('hidden', !on || coachDismissed);
    if (!on) showAppCoach();
  }
  function showAppCoach() {
    let pending = false;
    try { pending = localStorage.getItem(APP_COACH_KEY) === '1'; } catch (e) {}
    if (pending && Q.isStandalone()) { endAppCoach(); pending = false; }
    const settingsOpen = !$('settings-sheet').classList.contains('hidden');
    $('coach-app').classList.toggle('hidden', !pending || settingsOpen || $('panel').classList.contains('hidden'));
  }
  function endAppCoach() {
    try { localStorage.removeItem(APP_COACH_KEY); } catch (e) {}
    $('coach-app').classList.add('hidden');
  }
  $('coach-app-go').onclick = () => { endAppCoach(); Q.homeGuide('攤主叫號'); };
  $('coach-app-later').onclick = endAppCoach;
  $('btn-home-guide').onclick = () => { closeSettings(); Q.homeGuide('攤主叫號'); };
  function finishOnboarding() {
    if (onboarding() && !Q.isStandalone()) try { localStorage.setItem(APP_COACH_KEY, '1'); } catch (e) {}
    try { localStorage.removeItem(ONBOARD_KEY); } catch (e) {}
    $('btn-settings').classList.remove('blink');
    $('coach').classList.add('hidden');
  }
  $('coach-go').onclick = openSettings;
  $('coach-later').onclick = () => { coachDismissed = true; $('coach').classList.add('hidden'); }; // ⚙️ keeps blinking until opened

  const NEWS_KEY = 'queue-news-seen:' + (BASE || '/');
  const news = window.CHANGELOG || [];
  let seenNews = '';
  try { seenNews = localStorage.getItem(NEWS_KEY) || ''; } catch (e) {}
  const latestNews = news.length ? news[0].id : '';
  function renderNewsDot() {
    const unread = latestNews && latestNews !== seenNews;
    $('news-dot').classList.toggle('hidden', !unread);
    $('btn-news').classList.toggle('ring', Boolean(unread));
    $('btn-news').setAttribute('aria-label', unread ? '更新內容（有新的更新）' : '更新內容');
  }
  function openNews() {
    const previous = seenNews;
    $('news-list').innerHTML = news.length
      ? news.map((n) => `<div class="news-entry">
          <div class="when">${esc(n.date)}${!previous || n.id > previous ? '<span class="new">NEW</span>' : ''}</div>
          <h3>${esc(n.title)}</h3>
          <ul>${n.items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>
        </div>`).join('')
      : '<p class="muted">目前沒有更新內容。</p>';
    $('news').classList.remove('hidden');
    seenNews = latestNews;
    try { localStorage.setItem(NEWS_KEY, latestNews); } catch (e) {}
    renderNewsDot();
  }
  const closeNews = () => $('news').classList.add('hidden');
  $('btn-news').onclick = openNews;
  $('news-close').onclick = closeNews;
  $('news').addEventListener('click', (e) => { if (e.target.id === 'news') closeNews(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeNews(); closeSettings(); } });
  renderNewsDot();

  load();
})();
