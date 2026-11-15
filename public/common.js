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

  return { BASE, toast, esc, itemsText, itemsChips, guestUrl, qrSvg, inAppBrowser, isIOS, wsUrl };
})();
