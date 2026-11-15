'use strict';
/* Shared helpers for every page. A booth lives either at the site root or at /b/<slug>/. */
window.Q = (function () {
  const BASE = (location.pathname.match(/^\/b\/[a-z0-9-]+/) || [''])[0];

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

  // ----- "install as an app" card (home-screen web app) -----
  const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e;
    document.querySelectorAll('[data-install-btn]').forEach((b) => b.classList.remove('hidden'));
  });

  /** Show install steps in `el` unless already running as an app or dismissed. */
  function installCard(el, appName) {
    if (!el || isStandalone()) return;
    const key = 'queue-install-dismissed:' + location.pathname;
    try { if (localStorage.getItem(key)) return; } catch (e) {}
    const steps = isIOS
      ? `① 用 <b>Safari</b> 打開這一頁<br />② 點下方「分享」按鈕<br />③ 選「<b>加入主畫面</b>」（iOS 26 以上請打開「以網頁 App 開啟」）`
      : `點 Chrome 右上角「⋮」→「<b>加到主畫面</b>」或「<b>安裝應用程式</b>」`;
    el.innerHTML = `<h2>📲 把「${esc(appName)}」裝成 App</h2>
      <p class="muted" style="margin:0 0 8px">裝好後，主畫面會多一個圖示，點開就是全螢幕的${esc(appName)}，不用再找網址。第一次打開 App 時要再登入一次。</p>
      <p style="margin:0 0 12px;line-height:1.8">${steps}</p>
      <div class="row">
        <button class="btn ${installPrompt ? '' : 'hidden'}" data-install-btn>立即安裝</button>
        <button class="btn ghost" data-install-close>不用了</button>
      </div>`;
    el.classList.remove('hidden');
    el.querySelector('[data-install-btn]').onclick = async () => {
      if (!installPrompt) return;
      installPrompt.prompt();
      const r = await installPrompt.userChoice.catch(() => null);
      installPrompt = null;
      if (r && r.outcome === 'accepted') el.classList.add('hidden');
    };
    el.querySelector('[data-install-close]').onclick = () => {
      el.classList.add('hidden');
      try { localStorage.setItem(key, '1'); } catch (e) {}
    };
  }

  return { BASE, toast, esc, itemsText, itemsChips, guestUrl, qrSvg, inAppBrowser, isIOS, wsUrl, isStandalone, installCard };
})();
