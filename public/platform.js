'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const { toast, esc } = Q;
  const PIN_KEY = 'queue-platform-pin';
  let pin = '';
  let installShown = false;
  try { pin = localStorage.getItem(PIN_KEY) || ''; } catch (e) {}
  const savePin = (v) => { try { v ? localStorage.setItem(PIN_KEY, v) : localStorage.removeItem(PIN_KEY); } catch (e) {} };

  async function api(path, body) {
    const res = await fetch('/api/platform' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'x-platform-pin': pin },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { pin = ''; savePin(''); show('login'); throw new Error('密碼錯誤'); }
    if (!res.ok) throw new Error(data.error || '操作失敗');
    return data;
  }

  function show(which) {
    ['setup', 'login', 'panel'].forEach((id) => $(id).classList.toggle('hidden', id !== which));
  }

  const urls = (slug) => {
    const base = `${location.origin}/b/${slug}`;
    return { guest: base + '/', admin: base + '/admin', poster: base + '/poster' };
  };

  function message(b) {
    const u = urls(b.slug);
    return `【${b.name} 電子叫號系統】

叫號台網址（攤主用）：
${u.admin}?openExternalBrowser=1
（請用 Safari 或 Chrome 開啟，不要在 LINE、IG 裡面開，否則連接 Discord 會失敗）

━━ 活動前（約 5 分鐘）━━
1. 用手機打開上面的網址
2. 第一次打開會要你「設定攤主密碼」，請設定至少 6 碼並記好
3. 點最下面「設定」確認攤位名稱和服務項目 → 按「儲存設定」
4. 按「開啟 QR code 海報」→ 截圖 → 列印擺在攤位上
5. 建議把叫號台裝成 App：iPhone 用 Safari 點「分享 → 加入主畫面」；Android 點 Chrome「⋮ → 加到主畫面」

━━ 活動當天 ━━
・開攤前到設定區按「清空所有號碼」
・來賓付款後掃 QR code、選購買項目、取號
・按「叫下一號」，來賓手機會跳出通知，兩邊都會顯示購買項目
・來賓到了按「完成」；沒來可以「再叫一次」或「過號」
・來賓號碼不見：在名單上按「補發」讓他掃

只需要手機，不用電腦。忘記密碼請聯絡我。`;
  }

  async function copy(text, done) {
    try { await navigator.clipboard.writeText(text); toast(done || '已複製'); }
    catch (e) { window.prompt('請手動複製：', text); }
  }

  // Discord server + channel list (for the per-booth channel picker)
  let dc = { guild: null, channels: [], at: 0 };
  async function loadDiscordChannels(force) {
    if (!force && Date.now() - dc.at < 60_000) return;
    try {
      const st = await api('/discord');
      dc.guild = st.enabled ? st.guild : null;
      dc.channels = dc.guild ? (await api('/discord/channels')).channels : [];
    } catch (e) { dc.channels = []; }
    dc.at = Date.now();
  }
  function channelPicker(b) {
    if (b.discordSource === 'owner') {
      return `<div class="dc-pick"><span>💬 Discord</span><span style="color:var(--text)">攤主自己的伺服器「${esc(b.discordGuildName || '')}」${b.discordChannelName ? ` · #${esc(b.discordChannelName)}` : '（還沒選頻道）'}</span></div>`;
    }
    if (!dc.guild) return '';
    const opts = ['<option value="">（不使用 Discord）</option>']
      .concat(dc.channels.map((c) => `<option value="${esc(c.id)}" ${c.id === b.discordChannelId ? 'selected' : ''}>#${esc(c.name)}</option>`));
    if (b.discordChannelId && !dc.channels.some((c) => c.id === b.discordChannelId)) {
      opts.push(`<option value="${esc(b.discordChannelId)}" selected>#${esc(b.discordChannelName || '已刪除的頻道')}</option>`);
    }
    return `<div class="dc-pick"><span>💬 Discord 頻道</span><select data-dc aria-label="${esc(b.name)} 的 Discord 頻道">${opts.join('')}</select>
      <button class="btn small ghost" data-act="dc-new" style="flex:none">建立新頻道</button></div>`;
  }

  /** Today's use of the Cloudflare free plan (estimate counted by the booths themselves). */
  function renderUsage(booths, u) {
    if (!u) return;
    const used = Math.max(u.worker, u.durable);
    const pct = Math.min(100, (used / u.limit) * 100);
    const level = pct >= 85 ? 'danger' : pct >= 60 ? 'warn' : '';
    const reset = new Date(u.resetAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
    const guests = booths.reduce((n, b) => n + (b.today || 0), 0);
    const perGuest = guests ? used / guests : 0;
    const left = perGuest && guests >= 20 ? Math.max(0, Math.floor((u.limit - used) / perGuest)) : null;
    const top = booths.filter((b) => b.usage).sort((a, b) => Math.max(b.usage.worker, b.usage.durable) - Math.max(a.usage.worker, a.usage.durable)).slice(0, 5);
    $('usage').innerHTML = `
      <div class="stat-grid">
        <div><span class="label">今天來賓</span><b>${guests}</b></div>
        <div><span class="label">免費額度用了</span><b>${pct < 1 && used ? '<1' : Math.round(pct)}%</b></div>
      </div>
      <div class="usage-bar" role="progressbar" aria-label="免費額度用量" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(pct)}"><span class="${level}" style="width:${Math.max(pct, 1)}%"></span></div>
      <p class="muted" style="margin:0 0 6px">約 ${used.toLocaleString()} / ${u.limit.toLocaleString()} 次請求，每天 <b>${reset}</b> 歸零重新計算。${left !== null ? `照今天的速度，還能再服務大約 <b>${left.toLocaleString()}</b> 組來賓。` : ''}</p>
      ${level === 'danger' ? '<p style="margin:0 0 6px;color:var(--danger);font-weight:700">⚠️ 快用完了！用完後到歸零前都無法取號、叫號。</p>' : level === 'warn' ? '<p style="margin:0 0 6px;color:var(--warn);font-weight:700">今天用量偏高，請留意。</p>' : ''}
      ${top.length ? `<details><summary class="muted">各攤位用量</summary><div class="bars" style="margin-top:8px">${top.map((b) => {
        const n = Math.max(b.usage.worker, b.usage.durable);
        return `<div class="bar"><span class="k">${esc(b.name)}</span><span class="track"><span class="fill" style="width:${used ? (n / used) * 100 : 0}%;display:block"></span></span><span class="n">${n.toLocaleString()}</span></div>`;
      }).join('')}</div></details>` : ''}
      <p class="hint" style="margin:8px 0 0">這是系統自己估算的數字，實際以 Cloudflare 後台為準：Workers 和 Pages → booth-amy → 指標（Metrics）。超過額度不會收費，只是當天暫停服務。</p>`;
  }

  async function loadBooths() {
    try {
      await loadDiscordChannels();
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      const { booths, usage } = await api('/booths?since=' + midnight.getTime());
      renderUsage(booths, usage);
      show('panel');
      if (!installShown) { installShown = true; Q.installCard($('install-card'), '攤位平台'); }
      $('booth-count').textContent = `（${booths.length} 個）`;
      if (!booths.length) { $('booths').innerHTML = '<p class="muted">還沒有攤位，用下方「建立新攤位」建立第一個。</p>'; return; }
      $('booths').innerHTML = booths.map((b) => {
        const u = urls(b.slug);
        return `<div class="booth" data-slug="${esc(b.slug)}">
          <div class="head">${b.logo ? `<img src="${esc(b.logo)}" alt="" />` : `<span class="dot" style="background:${esc(b.themeColor || '#ee6f57')}"></span>`}<b>${esc(b.name)}</b><span class="muted">代碼 ${esc(b.slug)}</span></div>
          <div class="muted" style="font-size:0.9rem">目前叫號 <b>${b.nowServing || '—'}</b> · 等待 <b>${b.waiting || 0}</b> 組 · 今天 <b>${b.today ?? 0}</b> 組來賓 · 已發到 <b>${b.issued || 0}</b> 號</div>
          ${b.pinConfigured ? '' : '<p class="hint" style="margin:0;color:var(--accent-dark)">⚠️ 攤主還沒設定密碼，請盡快把叫號台網址交給攤主。</p>'}
          <div class="link-row">叫號台 <code>${esc(u.admin)}</code><button class="btn small ghost" data-copy="${esc(u.admin)}">複製</button></div>
          <div class="link-row">來賓頁 <code>${esc(u.guest)}</code><button class="btn small ghost" data-copy="${esc(u.guest)}">複製</button></div>
          ${channelPicker(b)}
          <div class="row">
            <button class="btn small" data-act="message">複製給攤主的說明</button>
            <a class="btn small secondary" href="${esc(u.admin)}" target="_blank">開啟叫號台</a>
            <a class="btn small secondary" href="${esc(u.poster)}" target="_blank">海報</a>
          </div>
          <details><summary class="muted">重設攤主密碼／刪除攤位</summary>
            <div style="margin-top:10px">
              <div class="row"><input type="password" placeholder="新的攤主密碼" data-newpin autocomplete="new-password" /><button class="btn small secondary" data-act="pin" style="flex:none">重設</button></div>
              <button class="btn small ghost" data-act="delete" style="margin-top:10px;color:#b00">刪除這個攤位（資料無法復原）</button>
            </div>
          </details>
        </div>`;
      }).join('');
      $('booths')._data = booths;
    } catch (e) { if (e.message !== '密碼錯誤') toast(e.message); }
  }

  $('booths').addEventListener('click', async (e) => {
    const c = e.target.closest('[data-copy]');
    if (c) return copy(c.dataset.copy, '網址已複製');
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const box = b.closest('.booth');
    const slug = box.dataset.slug;
    const booth = ($('booths')._data || []).find((x) => x.slug === slug);
    if (b.dataset.act === 'message') return copy(message(booth), '說明已複製，可以直接貼到 LINE');
    if (b.dataset.act === 'pin') {
      const np = box.querySelector('[data-newpin]').value;
      if (np.length < 4) return toast('密碼至少 4 個字元');
      try { await api(`/booths/${slug}/pin`, { pin: np }); toast('攤主密碼已重設，請告訴攤主新密碼'); box.querySelector('[data-newpin]').value = ''; } catch (err) { toast(err.message); }
    }
    if (b.dataset.act === 'dc-new') {
      try {
        const { channel } = await api('/discord/channels', { name: booth.name });
        await api(`/booths/${slug}/discord`, { channelId: channel.id });
        toast(`已建立 #${channel.name} 並指定給「${booth.name}」`);
        await loadDiscordChannels(true);
        loadBooths();
      } catch (err) { toast(err.message); }
      return;
    }
    if (b.dataset.act === 'delete') {
      if (!confirm(`確定要刪除「${booth.name}」嗎？所有號碼和統計資料都會刪除，無法復原。`)) return;
      try { await api(`/booths/${slug}/delete`, {}); toast('已刪除'); loadBooths(); } catch (err) { toast(err.message); }
    }
  });

  $('booths').addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-dc]');
    if (!sel) return;
    const slug = sel.closest('.booth').dataset.slug;
    try {
      const r = await api(`/booths/${slug}/discord`, { channelId: sel.value || null });
      toast(r.channel ? `已指定 #${r.channel.name}` : '已取消這個攤位的 Discord 通知');
      loadBooths();
    } catch (err) { toast(err.message); }
  });

  $('create-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const b = await api('/booths', { name: $('new-name').value, slug: $('new-slug').value });
      $('new-name').value = '';
      $('new-slug').value = '';
      toast(`已建立「${b.name}」`);
      loadBooths();
    } catch (err) { toast(err.message); }
  };

  $('setup-form').onsubmit = async (e) => {
    e.preventDefault();
    const a = $('setup-pin').value;
    if (a !== $('setup-pin2').value) return toast('兩次輸入的密碼不一樣');
    const res = await fetch('/api/platform/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: a }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return toast(data.error || '設定失敗');
    pin = a;
    savePin(pin);
    toast('平台密碼設定完成 ✅');
    loadBooths();
  };

  $('login-form').onsubmit = async (e) => {
    e.preventDefault();
    pin = $('pin').value;
    try { await api('/booths'); savePin(pin); loadBooths(); } catch (err) { toast(err.message); }
  };

  // ----- Discord setup -----
  async function loadDiscord() {
    try {
      const d = await api('/discord');
      const step = (done, text) => `<li style="margin-bottom:12px">${done ? '✅' : '⬜'} ${text}</li>`;
      const copyRow = (v) => `<div class="link-row" style="margin-top:4px"><code>${esc(v)}</code><button class="btn small ghost" data-copy="${esc(v)}">複製</button></div>`;
      let guildPicker = '';
      if (d.enabled) {
        try {
          const { guilds } = await api('/discord/guilds');
          guildPicker = guilds.length
            ? `<div class="row" style="margin-top:6px"><select id="dc-guild">${guilds.map((g) => `<option value="${esc(g.id)}" ${d.guild && d.guild.id === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>
               <button class="btn small secondary" id="btn-dc-guild" style="flex:none">使用這個伺服器</button></div>`
            : '<div class="hint" style="margin:4px 0 0">機器人還沒加入任何伺服器，請先完成上一步。</div>';
        } catch (e) { guildPicker = `<div class="hint" style="margin:4px 0 0">${esc(e.message)}</div>`; }
      }
      $('discord-body').innerHTML = `
        <p class="muted" style="margin-top:0">你建立一個 Discord 伺服器，裡面每個攤位一個頻道。來賓取號後按「用 Discord 接收通知」授權一次，就會自動加入伺服器；叫到號時，系統在那個攤位的頻道 @ 他，手機鎖定也會跳通知。</p>
        <ol style="list-style:none;padding:0;margin:0">
          ${step(d.enabled, `存入 Discord 機器人的資料${d.enabled ? '' : `：在電腦的 queue-system 資料夾依序執行，每一行貼上對應的值
            <pre style="white-space:pre-wrap;background:var(--accent-tint);padding:10px;border-radius:10px;font-size:0.78rem;margin:6px 0 0">npx wrangler secret put DISCORD_APPLICATION_ID --name booth-amy
npx wrangler secret put DISCORD_BOT_TOKEN --name booth-amy
npx wrangler secret put DISCORD_CLIENT_SECRET --name booth-amy</pre><span class="hint">完成後重新整理這一頁。</span>`}`)}
          ${step(false, `到 Discord Developer Portal → <b>OAuth2</b> → <b>Redirects</b>，按「Add Redirect」貼上這個網址，再按 Save：${copyRow(d.redirectUrl)}`)}
          ${step(false, d.botReady ? `<a href="${esc(d.botInvite)}" target="_blank" rel="noopener">邀請機器人進你的 Discord 伺服器</a>（要有該伺服器的「管理伺服器」權限）` : '邀請機器人進你的 Discord 伺服器')}
          ${step(Boolean(d.guild), `選擇平台使用的伺服器${d.guild ? `：<b>${esc(d.guild.name)}</b>` : ''}${guildPicker}`)}
          ${step(false, '到上方「所有攤位」，在每個攤位的「💬 Discord 頻道」選擇頻道，或按「建立新頻道」')}
        </ol>`;
      const g = $('btn-dc-guild');
      if (g) g.onclick = async () => {
        try { const r = await api('/discord/guild', { id: $('dc-guild').value }); toast(`已設定伺服器：${r.guild.name}`); await loadDiscordChannels(true); loadDiscord(); loadBooths(); } catch (e) { toast(e.message); }
      };
      $('discord-body').querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy, '已複製')));
    } catch (e) { $('discord-body').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  }
  $('discord').addEventListener('toggle', () => { if ($('discord').open) loadDiscord(); });

  $('btn-refresh').onclick = loadBooths;
  // keep the list fresh while the page is open (skip while the owner is typing)
  setInterval(() => {
    if (pin && !$('panel').classList.contains('hidden') && document.visibilityState === 'visible' && !document.activeElement.matches('input, select')) loadBooths();
  }, 30000);
  $('btn-logout').onclick = () => { pin = ''; savePin(''); show('login'); };
  $('btn-pin').onclick = async () => {
    const np = $('set-pin').value;
    if (np.length < 4) return toast('密碼至少 4 個字元');
    try { await api('/password', { newPin: np }); pin = np; savePin(pin); $('set-pin').value = ''; toast('平台密碼已更新'); } catch (e) { toast(e.message); }
  };

  Q.springPress();

  (async function init() {
    if (pin) return loadBooths();
    const st = await fetch('/api/platform/status').then((r) => r.json()).catch(() => ({ pinConfigured: true }));
    show(st.pinConfigured ? 'login' : 'setup');
  })();
})();
