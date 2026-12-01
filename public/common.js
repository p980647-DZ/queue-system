'use strict';
/* Shared helpers for every page. A booth lives either at the site root or at /b/<slug>/. */
window.Q = (function () {
  const BASE = (location.pathname.match(/^\/b\/[a-z0-9-]+/) || [''])[0];

  // ----- rounded number font (small; Chinese text keeps the phone's own font) -----
  if (!document.getElementById('font-num')) {
    const f = document.createElement('link');
    f.id = 'font-num';
    f.rel = 'stylesheet';
    f.href = 'https://fonts.googleapis.com/css2?family=Nunito:wght@700;800;900&display=swap';
    document.head.appendChild(f);
  }

  // ----- booth theme colour -----
  const PALETTE = [
    ['珊瑚', '#ee6f57'], ['櫻花', '#e2557f'], ['薰衣草', '#8a63d2'], ['天空', '#2f86d6'],
    ['薄荷', '#1f9a7e'], ['抹茶', '#5f8f2f'], ['琥珀', '#cf7d12'], ['墨黑', '#3b3a45'],
  ];
  const THEME_KEY = 'queue-theme:' + (BASE || '/');
  function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  function mix(hex, other, t) {
    const a = hexToRgb(hex), b = hexToRgb(other);
    return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, '0')).join('');
  }
  function applyTheme(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex || '')) return;
    const r = document.documentElement.style;
    r.setProperty('--accent', hex);
    r.setProperty('--accent-dark', mix(hex, '#000000', 0.2));
    r.setProperty('--accent-soft', mix(hex, '#ffffff', 0.8));
    r.setProperty('--accent-tint', mix(hex, '#ffffff', 0.93));
    r.setProperty('--border', mix(hex, '#ffffff', 0.68));
    r.setProperty('--bg', mix(hex, '#ffffff', 0.94));
    r.setProperty('--bg2', mix(hex, '#ffffff', 0.78));
    r.setProperty('--line', mix(hex, '#ffffff', 0.88));
    const meta = document.querySelector('meta[name=theme-color]');
    if (meta) meta.content = hex;
    try { localStorage.setItem(THEME_KEY, hex); } catch (e) {}
  }
  try { applyTheme(localStorage.getItem(THEME_KEY)); } catch (e) {} // no colour flash on reload

  // ----- feedback -----
  function haptic(pattern) { try { if (navigator.vibrate) navigator.vibrate(pattern || 15); } catch (e) {} }
  /** Big centred confirmation, e.g. after calling a number. */
  function flash(big, title, sub) {
    document.querySelectorAll('.flash').forEach((x) => x.remove());
    const el = document.createElement('div');
    el.className = 'flash';
    el.innerHTML = `<div class="box">${big ? `<div class="big">${esc(big)}</div>` : ''}<div class="t">${esc(title || '')}</div>${sub ? `<div class="s">${esc(sub)}</div>` : ''}</div>`;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 1400);
  }
  /** Bottom bar with an undo button for a few seconds. */
  let undoTimer = null;
  function undoBar(text, onUndo) {
    document.querySelectorAll('.undo-bar').forEach((x) => x.remove());
    clearTimeout(undoTimer);
    const el = document.createElement('div');
    el.className = 'undo-bar';
    el.innerHTML = `<span>${esc(text)}</span><button type="button">復原</button><i class="timer"></i>`;
    el.querySelector('button').onclick = () => { el.remove(); clearTimeout(undoTimer); onUndo(); };
    document.body.appendChild(el);
    undoTimer = setTimeout(() => el.remove(), 6000);
  }

  /** Square-crop and shrink an image file to a data URL (for booth logos). */
  function resizeImage(file, size) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, size, size);
        const s = Math.min(img.width, img.height);
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        URL.revokeObjectURL(img.src);
        resolve(c.toDataURL('image/jpeg', 0.86));
      };
      img.onerror = () => reject(new Error('無法讀取這張圖片'));
      img.src = URL.createObjectURL(file);
    });
  }

  function toast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 3200);
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function itemsText(items) {
    return (items || []).map((i) => (i.qty > 1 ? `${i.name}×${i.qty}` : i.name)).join('、');
  }
  function itemsChips(items) {
    return (items || []).map((i) => `<span class="chip">${esc(i.name)}${i.qty > 1 ? ' ×' + i.qty : ''}</span>`).join('');
  }

  /** Guest page URL; LINE opens links with openExternalBrowser=1 in the phone's real browser. */
  function guestUrl(params) {
    const u = new URL(location.origin + BASE + '/');
    Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
    u.searchParams.set('openExternalBrowser', '1');
    return u.toString();
  }

  function qrSvg(text, cell) {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: cell || 6, margin: 2, scalable: true });
  }

  function inAppBrowser() {
    const ua = navigator.userAgent;
    if (/\bLine\//i.test(ua)) return 'LINE';
    if (/Instagram/i.test(ua)) return 'Instagram';
    if (/FBAN|FBAV|FB_IAB|FBIOS|Messenger/i.test(ua)) return 'Facebook';
    if (/MicroMessenger/i.test(ua)) return '微信';
    if (/Barcelona/i.test(ua)) return 'Threads';
    return null;
  }

  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  function wsUrl(query) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${BASE}/api/ws${query ? '?' + query : ''}`;
  }

  /** URL of the current page that LINE opens in the phone's real browser. */
  function externalUrl(extra) {
    const u = new URL(location.href);
    Object.entries(extra || {}).forEach(([k, v]) => u.searchParams.set(k, v));
    u.searchParams.set('openExternalBrowser', '1');
    return u.toString();
  }

  /**
   * Discord sign-in (passkeys, two-factor) fails inside LINE / IG / FB browsers.
   * If we're in one, explain and offer to reopen in Safari/Chrome; returns true
   * when the caller should stop.
   */
  function needRealBrowser(what) {
    const app = inAppBrowser();
    if (!app) return false;
    const url = externalUrl();
    const how = isIOS
      ? t('點右上角「⋯」或分享按鈕，選「<b>在 Safari 中開啟</b>」')
      : t('點右上角「⋮」，選「<b>用瀏覽器開啟</b>」');
    const box = document.createElement('div');
    box.className = 'sheet-backdrop';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.innerHTML = `<div class="sheet">
      <div class="sheet-head"><h2>${t('請改用 {b} 開啟', { b: isIOS ? 'Safari' : 'Chrome' })}</h2></div>
      <p style="margin:0 0 10px">${t('你現在在 <b>{app}</b> 內建的瀏覽器裡。{what}時，Discord 會要求登入驗證（密碼金鑰、雙重認證），在這裡會一直顯示「發生錯誤」。', { app: esc(app), what: esc(t(what || '連接 Discord')) })}</p>
      <p style="margin:0 0 14px;line-height:1.8">${t('{how}，再按一次就可以了。', { how })}</p>
      <div class="row">
        ${app === 'LINE' ? `<a class="btn" data-go>${t('用手機瀏覽器開啟')}</a>` : ''}
        ${isIOS && app !== 'LINE' ? `<a class="btn" data-safari>${t('用 Safari 開啟')}</a>` : ''}
        <button type="button" class="btn secondary" data-copy>${t('複製網址')}</button>
        <button type="button" class="btn ghost" data-close>${t('關閉')}</button>
      </div>
    </div>`;
    document.body.appendChild(box);
    const go = box.querySelector('[data-go]');
    if (go) go.href = url;
    const safari = box.querySelector('[data-safari]');
    if (safari) safari.href = 'x-safari-' + url; // iOS 17+: opens Safari from in-app browsers
    box.querySelector('[data-copy]').onclick = async () => {
      try { await navigator.clipboard.writeText(url); toast(t('已複製，請貼到 Safari 或 Chrome 的網址列')); }
      catch (e) { window.prompt(t('請複製這個網址，貼到 Safari 或 Chrome：'), url); }
    };
    box.querySelector('[data-close]').onclick = () => box.remove();
    box.addEventListener('click', (e) => { if (e.target === box) box.remove(); });
    return true;
  }

  // ----- language (guest page): 中文 / English / 日本語 -----
  const LANGS = ['zh', 'en', 'ja'];
  let lang = 'zh';
  /** Translate a Chinese source string; {name} placeholders are filled from vars. */
  function t(key, vars) {
    const dict = (window.I18N && window.I18N[lang]) || null;
    let s = (dict && dict[key]) || key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
    return s;
  }
  function detectLang() {
    try { const saved = localStorage.getItem('queue-lang'); if (LANGS.includes(saved)) return saved; } catch (e) {}
    const nav = (navigator.languages || [navigator.language || 'zh']).map((l) => String(l).toLowerCase());
    for (const l of nav) {
      if (l.startsWith('zh')) return 'zh';
      if (l.startsWith('ja')) return 'ja';
      if (l.startsWith('en')) return 'en';
    }
    return 'zh';
  }
  function setLang(l, remember) {
    lang = LANGS.includes(l) ? l : 'zh';
    if (remember) try { localStorage.setItem('queue-lang', lang); } catch (e) {}
    document.documentElement.lang = { zh: 'zh-Hant', en: 'en', ja: 'ja' }[lang];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      if (!el.dataset.src) el.dataset.src = el.textContent.trim();
      el.textContent = t(el.dataset.src);
    });
    document.querySelectorAll('[data-i18n-html]').forEach((el) => {
      if (!el.dataset.src) el.dataset.src = el.innerHTML.trim();
      el.innerHTML = t(el.dataset.src);
    });
    document.querySelectorAll('[data-i18n-ph]').forEach((el) => {
      if (!el.dataset.srcPh) el.dataset.srcPh = el.getAttribute('placeholder') || '';
      el.setAttribute('placeholder', t(el.dataset.srcPh));
    });
    return lang;
  }
  const locale = () => ({ zh: 'zh-TW', en: 'en-US', ja: 'ja-JP' }[lang]);
  const clock = (ms) => new Date(ms).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false });

  // ----- connection banner: shown when live updates drop (bad signal at the venue) -----
  let connDown = false;
  let connTimer = null;
  function connBanner() {
    let el = document.getElementById('conn-banner');
    if (!el) {
      el = document.createElement('div');
      el.id = 'conn-banner';
      el.className = 'conn-banner hidden';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.appendChild(el);
    }
    return el;
  }
  /** ok=false: show (after a short grace period, so brief blips stay quiet); ok=true: hide. */
  function connStatus(ok, downText) {
    const el = connBanner();
    clearTimeout(connTimer);
    if (!ok) {
      if (connDown) return;
      connTimer = setTimeout(() => {
        connDown = true;
        el.className = 'conn-banner down';
        el.textContent = downText || (navigator.onLine === false ? t('⚠️ 手機沒有網路，恢復後會自動重新連線') : t('⚠️ 網路中斷，重新連線中…'));
      }, navigator.onLine === false ? 0 : 2500);
      return;
    }
    if (!connDown) return;
    connDown = false;
    el.className = 'conn-banner up';
    el.textContent = t('✅ 已重新連線');
    connTimer = setTimeout(() => { el.className = 'conn-banner hidden'; }, 2200);
  }

  // ----- "install as an app" card (home-screen web app) -----
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    document.querySelectorAll('[data-install-guide]').forEach((b) => (b.textContent = '立即安裝'));
  });

  /** Which Safari layout the arrow should point at. */
  function safariLayout() {
    const ua = navigator.userAgent;
    if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ipad';
    const v = (ua.match(/Version\/(\d+)/) || [])[1];
    return Number(v) >= 26 ? 'ios26' : 'iphone';
  }
  const SHARE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-4px"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';
  const ARROW_SVG = '<svg viewBox="0 0 54 70" fill="currentColor" aria-hidden="true"><path d="M20 0h14v42h14L27 70 6 42h14z"/></svg>';

  /**
   * "Add to home screen" guide: dims the page and points a bobbing arrow at
   * the browser button to press (web pages can't add themselves on iPhone).
   * Android Chrome gets the one-tap install prompt when it is available.
   */
  async function homeGuide(appName) {
    if (isStandalone()) return toast(`已經是 App 了 ✅`);
    if (inAppBrowser()) return needRealBrowser('加入主畫面');
    if (!isIOS && installPrompt) {
      installPrompt.prompt();
      const r = await installPrompt.userChoice.catch(() => null);
      installPrompt = null;
      if (r && r.outcome === 'accepted') toast(`已加入主畫面 ✅ 之後從「${appName}」圖示打開`);
      return;
    }
    const layout = isIOS ? safariLayout() : 'android';
    const STEPS = {
      iphone: [`按下方中間的「分享」${SHARE_SVG}`, '往下滑，按「<b>加入主畫面</b>」', '按右上角「<b>加入</b>」'],
      ios26: ['按右下角的「<b>⋯</b>」', `按「分享」${SHARE_SVG}`, '往下滑，按「<b>加入主畫面</b>」', '確認「<b>以網頁 App 開啟</b>」是打開的，按「<b>加入</b>」'],
      ipad: [`按右上角的「分享」${SHARE_SVG}`, '往下滑，按「<b>加入主畫面</b>」', '按右上角「<b>加入</b>」'],
      android: ['按右上角的「<b>⋮</b>」', '按「<b>加到主畫面</b>」或「<b>安裝應用程式</b>」', '按「<b>安裝</b>」或「<b>新增</b>」'],
    }[layout];
    const box = document.createElement('div');
    box.className = 'hg ' + layout;
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', '加入主畫面');
    box.innerHTML = `<div class="hg-card">
        <div class="hg-kicker">把「${esc(appName)}」變成 App</div>
        <b class="hg-title">跟著箭頭按，共 ${STEPS.length} 步</b>
        <ol>${STEPS.map((x) => `<li>${x}</li>`).join('')}</ol>
        <p class="hg-after">完成後，主畫面會出現「${esc(appName)}」圖示，以後點它就能直接打開${isIOS ? '（第一次打開要再登入一次）' : ''}。</p>
        <button type="button" class="btn" data-hg-close>我知道了</button>
      </div>
      <div class="hg-arrow">${ARROW_SVG}</div>`;
    document.body.appendChild(box);
    const close = () => box.remove();
    box.querySelector('[data-hg-close]').onclick = close;
    box.addEventListener('click', (e) => { if (e.target === box) close(); });
  }

  /** Show install steps in `el` unless already running as an app or dismissed. */
  function installCard(el, appName) {
    if (!el || isStandalone()) return;
    const key = 'queue-install-dismissed:' + location.pathname;
    try { if (localStorage.getItem(key)) return; } catch (e) {}
    el.innerHTML = `<h2>📲 把「${esc(appName)}」變成 App</h2>
      <p class="muted" style="margin:0 0 12px">放到主畫面後，會多一個「${esc(appName)}」圖示，點開就是全螢幕，不用再找網址。</p>
      <div class="row">
        <button class="btn" data-install-guide>${!isIOS && installPrompt ? '立即安裝' : '教我怎麼做'}</button>
        <button class="btn ghost" data-install-close>不用了</button>
      </div>`;
    el.classList.remove('hidden');
    el.querySelector('[data-install-guide]').onclick = () => homeGuide(appName);
    el.querySelector('[data-install-close]').onclick = () => {
      el.classList.add('hidden');
      try { localStorage.setItem(key, '1'); } catch (e) {}
    };
  }

  /**
   * Spring press feedback for buttons (opt-in per page).
   * Press: shrink to 0.8. Release: spring back with a single overshoot of at
   * most 10% of the shrink (0.8 -> 1.02), settled within 0.45 s.
   * Skipped for form fields, toggles, everyday row controls (copy buttons),
   * anything marked data-no-bounce, and when the OS asks for reduced motion.
   */
  function springPress(root) {
    root = root || document;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
    const SKIP = 'input, select, textarea, label, summary, table, .link-row, .q-row, .stepper, .swatches, .seg, [data-no-bounce]';
    const PRESSED = 0.8;
    const OVERSHOOT = 0.1; // share of the shrink amount
    let active = null;

    const pick = (el) => {
      const b = el && el.closest && el.closest('button, .btn');
      return b && !b.disabled && !b.closest(SKIP) && b.animate ? b : null;
    };
    const currentScale = (el) => {
      const m = getComputedStyle(el).transform.match(/^matrix\(([^,]+)/);
      return m ? parseFloat(m[1]) : 1;
    };
    function press(el) {
      if (reduce.matches) return;
      el.getAnimations().forEach((a) => a.cancel());
      el.animate([{ transform: 'scale(1)' }, { transform: `scale(${PRESSED})` }], { duration: 120, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'forwards' });
      active = el;
    }
    function release() {
      const el = active;
      active = null;
      if (!el) return;
      const from = currentScale(el);
      el.getAnimations().forEach((a) => a.cancel());
      if (reduce.matches || from >= 1) return;
      const peak = 1 + (1 - from) * OVERSHOOT;
      const anim = el.animate([
        { transform: `scale(${from})`, easing: 'cubic-bezier(.25,.9,.35,1)' },
        { transform: `scale(${peak})`, offset: 0.6, easing: 'cubic-bezier(.45,0,.55,1)' },
        { transform: 'scale(1)' },
      ], { duration: 450 });
      anim.onfinish = () => anim.cancel();
    }

    root.addEventListener('pointerdown', (e) => {
      if (e.button > 0) return;
      const el = pick(e.target);
      if (el) press(el);
    });
    ['pointerup', 'pointercancel'].forEach((t) => window.addEventListener(t, release));
    root.addEventListener('pointerout', (e) => {
      if (active && e.target === active && !active.contains(e.relatedTarget)) release();
    });
    root.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { const el = pick(e.target); if (el) press(el); }
    });
    root.addEventListener('keyup', (e) => { if (e.key === 'Enter' || e.key === ' ') release(); });
  }

  return {
    springPress,
    BASE, toast, esc, itemsText, itemsChips, guestUrl, qrSvg, inAppBrowser, isIOS, externalUrl, t, setLang, detectLang, getLang: () => lang, clock, connStatus, needRealBrowser, wsUrl, isStandalone, installCard, homeGuide,
    PALETTE, applyTheme, haptic, flash, undoBar, resizeImage,
  };
})();
