'use strict';
(function () {
  const $ = (id) => document.getElementById(id);
  const { BASE, toast, esc, itemsChips } = Q;
  const STORE_KEY = 'queue-ticket:' + (BASE || '/');
  const STATUS_TEXT = { waiting: '等待中', called: '輪到你了！', skipped: '已過號', done: '已完成' };

  // ----- LINE / Instagram / Facebook in-app browsers can't receive notifications -----
  const inApp = Q.inAppBrowser();
  const params = new URLSearchParams(location.search);
  if (inApp === 'LINE' && !params.has('openExternalBrowser')) {
    params.set('openExternalBrowser', '1'); // LINE then opens the page in the phone's real browser
    location.replace(location.pathname + '?' + params.toString());
    return;
  }
  if (inApp) {
    const how = Q.isIOS ? '點右上角「⋯」或分享按鈕，選擇「<b>在 Safari 中開啟</b>」' : '點右上角「⋮」，選擇「<b>用瀏覽器開啟</b>」';
    $('inapp').innerHTML = `⚠️ 你正在 ${inApp} 內建的瀏覽器裡，<b>這裡收不到叫號通知</b>。<br />請${how}。號碼牌會跟著一起帶過去。`;
    $('inapp').classList.remove('hidden');
  }

  let config = null;
  let ticketId = null;
  let lastStatus = null;
  let swReg = null;
  let audioCtx = null;
  const joinKey = params.get('k'); // rotating QR token
  const picked = {}; // item name -> qty

  const store = {
    get() { try { return localStorage.getItem(STORE_KEY) || (BASE ? null : localStorage.getItem('queue-ticket-id')); } catch (e) { return null; } },
    set(v) { try { v ? localStorage.setItem(STORE_KEY, v) : localStorage.removeItem(STORE_KEY); if (!v && !BASE) localStorage.removeItem('queue-ticket-id'); } catch (e) {} },
  };

  async function api(path, opts) {
    const res = await fetch(BASE + path, {
      headers: { 'Content-Type': 'application/json' },
      ...opts,
      body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || '連線失敗'), { status: res.status });
    return data;
  }

  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

  // ----- sound / vibration while the page is open -----
  function unlockAudio() {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {}
  }
  function alertBeep() {
    if (navigator.vibrate) navigator.vibrate([400, 150, 400, 150, 800]);
    if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    [0, 0.35, 0.7].forEach((offset) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.3, t0 + offset);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + offset + 0.3);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(t0 + offset);
      osc.stop(t0 + offset + 0.3);
    });
  }
  document.addEventListener('touchstart', unlockAudio, { once: true, passive: true });
  document.addEventListener('click', unlockAudio, { once: true });

  // ----- take screen -----
  function renderPicker() {
    const items = config.items || [];
    $('pick-title').classList.toggle('hidden', !items.length);
    $('pick').innerHTML = items
      .map((name) => {
        const n = picked[name] || 0;
        return `<div class="pick-row ${n ? 'on' : ''}"><span class="name">${esc(name)}</span>
          <span class="stepper"><button type="button" data-item="${esc(name)}" data-d="-1" aria-label="減少">−</button>
          <b>${n}</b><button type="button" class="plus" data-item="${esc(name)}" data-d="1" aria-label="增加">＋</button></span></div>`;
      })
      .join('');
  }
  $('pick').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-item]');
    if (!b) return;
    const name = b.dataset.item;
    picked[name] = Math.max(0, Math.min(20, (picked[name] || 0) + Number(b.dataset.d)));
    Q.haptic(10);
    renderPicker();
  });

  /** Booth colour + logo on the page header. */
  function applyLook(themeColor, logo) {
    Q.applyTheme(themeColor);
    [$('logo'), $('t-logo')].forEach((img) => {
      if (logo) { if (img.getAttribute('src') !== logo) img.src = logo; img.classList.remove('hidden'); }
      else img.classList.add('hidden');
    });
    if (logo) {
      // iPhone uses this as the home-screen icon
      const touch = document.querySelector('link[rel=apple-touch-icon]');
      if (touch) touch.href = logo;
    }
  }

  function renderTake() {
    $('take').classList.remove('hidden');
    $('ticket').classList.add('hidden');
    $('brand').classList.remove('hidden');
    applyLook(config.themeColor, config.logo);
    $('booth').textContent = config.boothName;
    document.title = config.boothName;
    document.querySelectorAll('.n-ahead').forEach((el) => (el.textContent = config.notifyAhead));
    $('take-serving').textContent = config.nowServing || '—';
    $('take-waiting').textContent = config.waiting;
    $('take-eta').textContent = Math.round(config.waiting * config.minutesPerGroup);

    let msg = '';
    if (config.paused) msg = '目前暫停取號，請洽現場工作人員。';
    else if (config.joinMode === 'rotating' && !joinKey) msg = '📱 取號請掃描攤位現場工作人員出示的 QR code（QR code 會定時更換）。這個頁面可以查看目前的叫號進度。';
    $('join-msg').textContent = msg;
    $('join-msg').classList.toggle('hidden', !msg);
    $('join-form').classList.toggle('hidden', Boolean(msg));
    if (!msg) renderPicker();
    if (isStandalone) {
      $('standalone-hint').classList.remove('hidden');
      $('recover').open = true;
      const take = $('take');
      if (take.children[1] !== $('recover-card')) take.insertBefore($('recover-card'), take.children[1]);
    }
  }

  // ----- ticket screen -----
  function renderTicket(t) {
    $('take').classList.add('hidden');
    $('ticket').classList.remove('hidden');
    $('brand').classList.add('hidden'); // the ticket carries the booth name + logo
    applyLook(t.themeColor, t.logo);
    $('t-booth').textContent = t.boothName;
    $('t-time').textContent = new Date(t.createdAt).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false }) + ' 取號';
    document.title = `${t.number} 號 - ${t.boothName}`;
    $('my-number').textContent = t.number;
    $('my-code').textContent = t.code || '----';
    $('my-items').innerHTML = itemsChips(t.items);
    $('now-serving').textContent = t.nowServing || '—';
    $('ahead').textContent = t.ahead;
    $('eta').textContent = t.estimatedMinutes;

    // progress: how far along since taking the number
    const total = Math.max(t.aheadAtJoin ?? t.ahead, t.ahead);
    const pct = total ? Math.max(4, Math.round(((total - t.ahead) / total) * 100)) : 100;
    $('bar').style.width = pct + '%';
    $('bar').classList.toggle('near', t.ahead <= t.notifyAhead);
    $('bar-track').setAttribute('aria-valuenow', String(pct));
    $('bar-label').textContent = t.ahead === 0 ? '下一位就是你' : t.ahead <= t.notifyAhead ? '快輪到你了，請返回現場' : total > t.ahead ? `已前進 ${total - t.ahead} 組` : '';

    const badge = $('status-badge');
    badge.textContent = STATUS_TEXT[t.status] || t.status;
    badge.className = 'badge ' + t.status;
    $('ticket-card').classList.toggle('called', t.status === 'called');
    $('stats-card').classList.toggle('hidden', t.status !== 'waiting');

    let msg = '';
    if (t.status === 'waiting') {
      if (t.ahead === 0) msg = '下一位就是你，請立即返回現場！';
      else if (t.ahead <= t.notifyAhead) msg = `前面剩 ${t.ahead} 組，請返回現場排隊`;
      else msg = `前面剩 ${t.notifyAhead} 組時會通知你，可先離開逛逛`;
    } else if (t.status === 'called') msg = '請回到攤位，出示此頁面號碼';
    else if (t.status === 'skipped') msg = '已過號，請直接回到現場找小幫手安排';
    else if (t.status === 'done') msg = '感謝你的光臨！';
    $('status-msg').textContent = msg;

    const finished = t.status === 'done';
    $('notify-card').classList.toggle('hidden', finished);
    $('btn-cancel').classList.toggle('hidden', finished);
    if (finished) {
      store.set(null);
      if (!$('btn-new')) {
        const b = document.createElement('button');
        b.id = 'btn-new';
        b.className = 'btn secondary';
        b.style.margin = '0 18px 16px';
        b.style.width = 'calc(100% - 36px)';
        b.textContent = '重新取號';
        b.onclick = () => {
          history.replaceState(null, '', BASE + '/');
          ticketId = null;
          lastStatus = null;
          b.remove();
          refresh().then(connectLive);
        };
        $('ticket-card').appendChild(b);
      }
    }

    if (lastStatus && lastStatus !== 'called' && t.status === 'called') {
      alertBeep();
      if (document.visibilityState !== 'visible' && swReg && Notification.permission === 'granted') {
        swReg.showNotification(`輪到你了！${t.number} 號`, { body: '請回到攤位出示此頁面號碼', tag: 'called-' + t.id });
      }
    }
    lastStatus = t.status;
    renderNotify(t);
    renderDiscord(t);
  }

  // ----- Discord: link once, then get @mentioned in the booth's channel -----
  function renderDiscord(t) {
    const card = $('discord-card');
    const on = config && config.discord && config.discord.enabled && t.status !== 'done';
    card.classList.toggle('hidden', !on);
    if (!on) return;
    const channel = t.discordChannel ? `#${esc(t.discordChannel)}` : '攤位頻道';
    const openLink = t.discordChannelUrl ? `<a class="btn secondary" href="${esc(t.discordChannelUrl)}" target="_blank" rel="noopener">打開 Discord 頻道</a>` : '';
    if (t.hasDiscord) {
      $('discord-body').innerHTML = `<p style="margin:0 0 12px">✅ 已連結 Discord${t.discordName ? `（${esc(t.discordName)}）` : ''}。</p>
        <p class="muted" style="margin:0 0 12px">快輪到你和叫到號時，會在 <b>${channel}</b> 頻道 @ 你，手機鎖定也會跳通知。請不要把這個 Discord 伺服器設成靜音。</p>
        ${openLink}`;
    } else {
      $('discord-body').innerHTML = `<p class="muted" style="margin:0 0 12px">有 Discord 的話，按下面的按鈕授權一次，就會自動加入攤位的 Discord，叫到號時在 <b>${channel}</b> 頻道 @ 你。不用加入主畫面，手機鎖定也會跳通知。</p>
        <a class="btn" data-dc-link href="${BASE}/api/discord/connect?t=${encodeURIComponent(t.id)}">用 Discord 接收通知</a>
        <p class="hint" style="margin:10px 0 0">Discord 帳號要先完成 Email 驗證才能連結。如果看到「您需要認證帳號」，請到 Discord App →「帳號」驗證 Email 後再按一次。</p>`;
    }
  }

  // Discord sign-in fails inside LINE / IG / FB browsers: send them to the real browser first
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('[data-dc-link]');
    if (!a || !Q.inAppBrowser()) return;
    e.preventDefault();
    if (ticketId && !location.search.includes('t=')) history.replaceState(null, '', Q.externalUrl({ t: ticketId }));
    Q.needRealBrowser('用 Discord 接收通知');
  });

  // back from Discord's authorise page
  const DISCORD_RESULT = {
    ok: '已連結 Discord ✅ 叫到號時會在頻道 @ 你',
    cancel: '你取消了 Discord 授權，需要時可以再按一次',
    join: '無法自動加入 Discord 伺服器，請聯絡攤位工作人員',
    fail: 'Discord 連結失敗，請再試一次',
    off: '這個攤位目前沒有開放 Discord 通知',
  };
  if (params.get('discord')) {
    const r = params.get('discord');
    const why = params.get('why');
    setTimeout(() => toast((DISCORD_RESULT[r] || DISCORD_RESULT.fail) + (r === 'fail' && why ? `（代碼 ${why}）` : '')), 600);
    if (r === 'ok') Q.haptic([20, 40, 20]);
  }

  function renderNotify(t) {
    const btn = $('btn-notify');
    const msg = $('notify-msg');
    $('ios-hint').classList.add('hidden');
    if (inApp) {
      btn.classList.add('hidden');
      msg.textContent = `${inApp} 內建瀏覽器收不到通知，請依頁面最上方的說明改用手機瀏覽器開啟。`;
      return;
    }
    if (!pushSupported) {
      btn.classList.add('hidden');
      if (Q.isIOS && !isStandalone) {
        msg.textContent = '此頁開著時有聲音和震動提醒；想鎖定手機也收到通知，請依下列步驟操作。';
        $('ios-hint').classList.remove('hidden');
      } else {
        msg.textContent = '此瀏覽器不支援推播通知，請保持此頁開啟（會有聲音和震動提醒），或定時回來查看。';
      }
      return;
    }
    btn.classList.remove('hidden');
    if (Notification.permission === 'denied') {
      msg.textContent = '通知已被封鎖，請到手機設定允許此網站的通知。';
      btn.classList.add('hidden');
    } else if (t.hasPush && Notification.permission === 'granted') {
      msg.textContent = '✅ 通知已開啟，可以安心離開，輪到你時手機會跳出通知。';
      btn.textContent = '傳送測試通知';
      btn.className = 'btn secondary';
      btn.dataset.mode = 'test';
    } else {
      msg.textContent = '開啟通知後，即使離開攤位、手機鎖定，輪到你時也會跳出通知。';
      btn.textContent = '開啟通知';
      btn.className = 'btn';
      btn.dataset.mode = 'enable';
    }
  }

  // ----- data -----
  async function refresh() {
    try {
      if (ticketId) renderTicket(await api('/api/tickets/' + encodeURIComponent(ticketId)));
      else {
        config = await api('/api/config');
        renderTake();
      }
      $('conn').textContent = '';
    } catch (err) {
      if (err.status === 404 && ticketId) {
        store.set(null);
        ticketId = null;
        history.replaceState(null, '', BASE + '/');
        toast('找不到號碼牌，請重新取號');
        await refresh();
        return connectLive();
      }
      $('conn').textContent = '⚠️ 連線中斷，重新連線中…';
    }
  }

  /** iPhone Safari reads the manifest once per page load: reload so "加入主畫面" carries the ticket. */
  function reloadForHomeScreen(id) {
    if (!Q.isIOS || isStandalone || inApp) return false;
    location.replace(BASE + '/?t=' + encodeURIComponent(id));
    return true;
  }

  function setTicket(id) {
    ticketId = id;
    store.set(id);
    // keep the ticket in the URL, so "open in browser" / bookmarks / home-screen icons carry it along
    history.replaceState(null, '', BASE + '/?t=' + encodeURIComponent(id));
    $('manifest').href = BASE + '/manifest.webmanifest?t=' + encodeURIComponent(id);
  }

  $('btn-take').onclick = async () => {
    const items = Object.entries(picked).filter(([, q]) => q > 0).map(([name, qty]) => ({ name, qty }));
    if (config.itemsRequired && (config.items || []).length && !items.length) return toast('請先選擇購買的服務項目');
    const btn = $('btn-take');
    btn.disabled = true;
    try {
      const t = await api('/api/tickets', { method: 'POST', body: { existingId: store.get(), items, k: joinKey } });
      setTicket(t.id);
      if (reloadForHomeScreen(t.id)) return;
      renderTicket(t);
      connectLive();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  };

  $('recover-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const t = await api('/api/recover', { method: 'POST', body: { number: Number($('rec-number').value), code: $('rec-code').value.trim() } });
      setTicket(t.id);
      if (reloadForHomeScreen(t.id)) return;
      lastStatus = null;
      renderTicket(t);
      connectLive();
      toast(`已找回 ${t.number} 號`);
    } catch (err) {
      toast(err.message);
    }
  };

  $('btn-cancel').onclick = async () => {
    if (!confirm('確定要取消排隊嗎？取消後號碼將失效。')) return;
    await api('/api/tickets/' + encodeURIComponent(ticketId) + '/cancel', { method: 'POST' });
    refresh();
  };

  function urlBase64ToUint8Array(base64) {
    const pad = '='.repeat((4 - (base64.length % 4)) % 4);
    const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  $('btn-notify').onclick = async () => {
    const btn = $('btn-notify');
    if (btn.dataset.mode === 'test') {
      const r = await api('/api/tickets/' + encodeURIComponent(ticketId) + '/test-push', { method: 'POST' });
      toast(r.ok ? '已送出測試通知' : '測試失敗，請重新開啟通知');
      if (!r.ok) refresh();
      return;
    }
    btn.disabled = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('未允許通知');
      swReg = swReg || (await navigator.serviceWorker.register('/sw.js'));
      await navigator.serviceWorker.ready;
      if (!config) config = await api('/api/config');
      let sub = await swReg.pushManager.getSubscription();
      if (!sub) {
        sub = await swReg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(config.vapidPublicKey) });
      }
      await api('/api/tickets/' + encodeURIComponent(ticketId) + '/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
      toast('通知已開啟 ✅');
    } catch (err) {
      toast('開啟通知失敗：' + err.message);
    } finally {
      btn.disabled = false;
      refresh();
    }
  };

  // ----- live updates (WebSocket, auto-reconnect) -----
  let ws = null;
  let wsFor = null;
  let retry = 1000;
  function onLive(msg) {
    if (msg.type === 'ticket' && ticketId && msg.data.id === ticketId) renderTicket(msg.data);
    else if (msg.type === 'config' && !ticketId) {
      config = msg.data;
      renderTake();
    } else if (msg.type === 'gone') refresh();
  }
  function connectLive() {
    const target = ticketId || '';
    if (ws && wsFor === target && ws.readyState <= 1) return;
    if (ws) { ws.onclose = null; ws.close(); }
    wsFor = target;
    ws = new WebSocket(Q.wsUrl(target ? 't=' + encodeURIComponent(target) : ''));
    ws.onopen = () => { retry = 1000; $('conn').textContent = ''; };
    ws.onmessage = (e) => { if (e.data !== 'pong') try { onLive(JSON.parse(e.data)); } catch (err) {} };
    ws.onclose = () => {
      $('conn').textContent = '⚠️ 連線中斷，重新連線中…';
      setTimeout(connectLive, retry);
      retry = Math.min(retry * 2, 30000);
    };
  }
  setInterval(() => { if (ws && ws.readyState === 1) ws.send('ping'); }, 50000);
  setInterval(() => { if (!ws || ws.readyState !== 1) refresh(); }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { refresh(); connectLive(); }
  });

  Q.springPress();

  // ----- boot -----
  (async function init() {
    if (pushSupported && !inApp) {
      try { swReg = await navigator.serviceWorker.register('/sw.js'); } catch (e) {}
    }
    const id = params.get('t') || store.get();
    if (id) setTicket(id);
    try { config = await api('/api/config'); } catch (e) {}
    await refresh();
    connectLive();
  })();
})();
