'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const { BASE, toast, esc, itemsChips, itemsText } = Q;
  const PIN_KEY = 'queue-admin-pin:' + (BASE || '/');
  let pin = '';
  let state = null;
  const ONBOARD_KEY = 'queue-onboard:' + (BASE || '/'); // set when a new owner just created their password

  // LINE opens pages with openExternalBrowser=1 in the phone's real browser,
  // where Discord sign-in, notifications and "add to home screen" all work.
  if (Q.inAppBrowser() === 'LINE' && !new URLSearchParams(location.search).has('openExternalBrowser')) {
    location.replace(Q.externalUrl());
    return;
  }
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
      Q.installCard($('install-card'), '攤主叫號台');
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
    if (!confirm('確定要清空所有號碼並從 1 號重新開始嗎？統計資料也會一起清空，此動作無法復原。')) return;
    try { render(await api('/reset', {})); exportData = null; toast('已重置'); } catch (e) { toast(e.message); }
  };

  $('btn-logout').onclick = () => {
    pin = '';
    savePin('');
    showLogin();
  };

  Q.springPress();

  // ----- 🔔 update notes -----
  // ----- settings sheet (⚙️ top right) -----
  function openSettings() {
    $('settings-sheet').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    finishOnboarding();
  }
  function closeSettings() {
    $('settings-sheet').classList.add('hidden');
    document.body.style.overflow = '';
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
  }
  function finishOnboarding() {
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
