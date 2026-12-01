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
${u.admin}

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

  async function loadBooths() {
    try {
      const { booths } = await api('/booths');
      show('panel');
      if (!installShown) { installShown = true; Q.installCard($('install-card'), '攤位平台'); }
      $('booth-count').textContent = `（${booths.length} 個）`;
      if (!booths.length) { $('booths').innerHTML = '<p class="muted">還沒有攤位，用下方「建立新攤位」建立第一個。</p>'; return; }
      $('booths').innerHTML = booths.map((b) => {
        const u = urls(b.slug);
        return `<div class="booth" data-slug="${esc(b.slug)}">
          <div class="head">${b.logo ? `<img src="${esc(b.logo)}" alt="" />` : `<span class="dot" style="background:${esc(b.themeColor || '#ee6f57')}"></span>`}<b>${esc(b.name)}</b><span class="muted">代碼 ${esc(b.slug)}</span></div>
          <div class="muted" style="font-size:0.9rem">目前叫號 <b>${b.nowServing || '—'}</b> · 等待 <b>${b.waiting || 0}</b> 組 · 今日已發 <b>${b.issued || 0}</b> 號</div>
          ${b.pinConfigured ? '' : '<p class="hint" style="margin:0;color:var(--accent-dark)">⚠️ 攤主還沒設定密碼，請盡快把叫號台網址交給攤主。</p>'}
          <div class="link-row">叫號台 <code>${esc(u.admin)}</code><button class="btn small ghost" data-copy="${esc(u.admin)}">複製</button></div>
          <div class="link-row">來賓頁 <code>${esc(u.guest)}</code><button class="btn small ghost" data-copy="${esc(u.guest)}">複製</button></div>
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
    if (b.dataset.act === 'delete') {
      if (!confirm(`確定要刪除「${booth.name}」嗎？所有號碼和統計資料都會刪除，無法復原。`)) return;
      try { await api(`/booths/${slug}/delete`, {}); toast('已刪除'); loadBooths(); } catch (err) { toast(err.message); }
    }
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
      const step = (done, text) => `<li style="margin-bottom:8px">${done ? '✅' : '⬜'} ${text}</li>`;
      $('discord-body').innerHTML = `
        <p class="muted" style="margin-top:0">設定好之後，來賓可以選擇用 Discord 私訊接收叫號通知，所有攤位共用一個機器人。</p>
        <ol style="list-style:none;padding:0;margin:0">
          ${step(d.enabled, `在電腦終端機存入 Discord 的資料（見下方指令）${d.enabled ? '' : '<br /><span class="hint">完成後重新整理這一頁</span>'}`)}
          ${step(false, `到 Discord Developer Portal → General Information，把 <b>Interactions Endpoint URL</b> 設成：<div class="link-row" style="margin-top:4px"><code>${esc(d.interactionsUrl)}</code><button class="btn small ghost" data-copy="${esc(d.interactionsUrl)}">複製</button></div>`)}
          ${step(d.commandsRegistered, `註冊 <b>/叫號</b> 指令 ${d.enabled ? '<button class="btn small secondary" id="btn-dc-register">註冊</button>' : ''}`)}
          ${step(false, d.enabled ? `<a href="${esc(d.botInvite)}" target="_blank" rel="noopener">邀請機器人進你的伺服器</a>` : '邀請機器人進你的伺服器')}
          ${step(Boolean(d.serverInvite), `伺服器邀請連結（給來賓加入用）：${d.serverInvite ? esc(d.serverInvite) : '尚未設定'}`)}
        </ol>
        ${d.enabled ? '' : `<p class="hint" style="margin-top:8px">在 queue-system 資料夾依序執行，每一行會要你貼上對應的值：</p>
        <pre style="white-space:pre-wrap;background:#fdf5f0;padding:10px;border-radius:10px;font-size:0.8rem">npx wrangler secret put DISCORD_APPLICATION_ID --name booth-amy
npx wrangler secret put DISCORD_PUBLIC_KEY --name booth-amy
npx wrangler secret put DISCORD_BOT_TOKEN --name booth-amy
npx wrangler secret put DISCORD_INVITE_URL --name booth-amy</pre>`}`;
      const reg = $('btn-dc-register');
      if (reg) reg.onclick = async () => {
        try { await api('/discord/register', {}); toast('已註冊 /叫號 指令'); loadDiscord(); } catch (e) { toast(e.message); }
      };
      $('discord-body').querySelectorAll('[data-copy]').forEach((b) => (b.onclick = () => copy(b.dataset.copy, '已複製')));
    } catch (e) { $('discord-body').innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
  }
  $('discord').addEventListener('toggle', () => { if ($('discord').open) loadDiscord(); });

  $('btn-refresh').onclick = loadBooths;
  // keep the list fresh while the page is open (skip while the owner is typing)
  setInterval(() => {
    if (pin && !$('panel').classList.contains('hidden') && document.visibilityState === 'visible' && !document.activeElement.matches('input')) loadBooths();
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
