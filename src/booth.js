import { DurableObject } from 'cloudflare:workers';
import { generateVapidKeys, sendWebPush } from './webpush.js';
import { json, err, randomId, randomDigits, hmacToken, readJson, PinGuard, validPin, pinError } from './util.js';
import { discordEnabled, oauthEnabled, sendDm, sendChannel, postWebhook, WEBHOOK_RE, makeState, botAuthorizeUrl, guildTextChannels, guildTextChannelsResult, createTextChannel } from './discord.js';

/*
 * One Durable Object per booth. The legacy single-booth deployment lives in
 * the instance named "main" (served at the site root); booths created on the
 * platform page live at /b/<slug>/ in their own instance.
 */

const DEFAULT_ITEMS = ['寫真套組簽名', '拍立得', '合照'];

const DEFAULT_META = {
  boothName: '攤位叫號',
  nextNumber: 1,
  nowServing: null,
  notifyAhead: 3,
  avgMinutes: 3,
  autoEta: true,
  noShowMinutes: 5,
  autoSkip: false,
  joinMode: 'open', // 'open' = fixed poster QR, 'rotating' = QR changes every few minutes
  rotateMinutes: 5,
  items: DEFAULT_ITEMS,
  themeColor: '#ee6f57',
  logoVersion: null, // logo image lives in storage key "logo"
  itemsRequired: true,
  paused: false,
  doneCount: 0,
};

const MIN = 60_000;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const LOGO_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

export const itemsText = (items) =>
  (items || []).map((i) => (i.qty > 1 ? `${i.name}×${i.qty}` : i.name)).join('、');

/** Push / Discord texts in the language the guest picked on the ticket page. */
const PUSH_TEXT = {
  zh: {
    called: (n) => `輪到你了！${n} 號`,
    calledBody: (items, booth) => (items ? `項目：${items}\n` : '') + `請回到「${booth}」並出示此頁面號碼`,
    skipped: (n) => `${n} 號已過號`,
    skippedBody: () => '請直接回到現場，找小幫手安排。',
    near: (n) => `快輪到你了（${n} 號）`,
    nearBody: (idx) => (idx === 0 ? '下一位就是你，請立即返回現場排隊！' : `前面還有 ${idx} 組，請返回現場排隊。`),
    won: (n) => `🎉 恭喜 ${n} 號中獎！`,
    wonBody: (prize, booth) => `請到「${booth}」出示驗證碼，領取：${prize}`,
    test: () => '通知測試成功 ✅',
    testBody: (n) => `叫到 ${n} 號時會像這樣通知你`,
  },
  en: {
    called: (n) => `It's your turn! No. ${n}`,
    calledBody: (items, booth) => (items ? `Items: ${items}\n` : '') + `Please come back to "${booth}" and show your number.`,
    skipped: (n) => `No. ${n} was skipped`,
    skippedBody: () => 'Please come back and ask our staff for help.',
    near: (n) => `Almost your turn (No. ${n})`,
    nearBody: (idx) => (idx === 0 ? "You're next! Please come back now." : `${idx} group(s) ahead of you. Please head back to the booth.`),
    won: (n) => `🎉 No. ${n}, you won!`,
    wonBody: (prize, booth) => `Show your code at "${booth}" to collect: ${prize}`,
    test: () => 'Test notification ✅',
    testBody: (n) => `You'll be notified like this when No. ${n} is called.`,
  },
  ja: {
    called: (n) => `順番が来ました！${n} 番`,
    calledBody: (items, booth) => (items ? `内容：${items}\n` : '') + `「${booth}」に戻り、この画面の番号を見せてください。`,
    skipped: (n) => `${n} 番は順番を過ぎました`,
    skippedBody: () => 'ブースに戻ってスタッフにお声がけください。',
    near: (n) => `まもなく順番です（${n} 番）`,
    nearBody: (idx) => (idx === 0 ? '次があなたの番です。すぐにお戻りください！' : `あと ${idx} 組です。ブースにお戻りください。`),
    won: (n) => `🎉 ${n} 番の方、当選しました！`,
    wonBody: (prize, booth) => `「${booth}」で確認コードを見せて、${prize}をお受け取りください。`,
    test: () => '通知テスト成功 ✅',
    testBody: (n) => `${n} 番が呼ばれると、このように通知されます。`,
  },
};
const LANGS = new Set(Object.keys(PUSH_TEXT));
const textFor = (t) => PUSH_TEXT[t.lang] || PUSH_TEXT.zh;
const HISTORY_KEEP = 30;
const DRAWS_KEEP = 100;
/** Unbiased random integer in [0, n). */
function randomIndex(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}
const utcDay = () => new Date().toISOString().slice(0, 10); // Cloudflare's free quota resets at 00:00 UTC

export class QueueDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.guard = new PinGuard();
    this.recoverFails = new Map(); // number -> { count, until }
    this.recoverGlobal = { count: 0, since: 0 };
    ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get('meta');
      this.meta = { ...DEFAULT_META, ...(stored || {}) };
      if (!stored && env.BOOTH_NAME) this.meta.boothName = env.BOOTH_NAME;
      this.tickets = new Map();
      for (const t of (await ctx.storage.list({ prefix: 't:' })).values()) this.tickets.set(t.id, t);
      this.auth = (await ctx.storage.get('auth')) || null;
      this.vapid = (await ctx.storage.get('vapid')) || null;
      this.usage = (await ctx.storage.get('usage')) || null;
    });
  }

  // ---------- usage estimate (shown on the platform page) ----------
  /** kind: 'ext' (request through the Worker), 'page' (a page load), 'internal', 'ws' (socket message). */
  count(kind) {
    const day = utcDay();
    if (!this.usage || this.usage.day !== day) this.usage = { day, ext: 0, page: 0, internal: 0, ws: 0, n: 0 };
    this.usage[kind]++;
    if (++this.usage.n % 20 === 0) this.ctx.waitUntil(this.ctx.storage.put('usage', this.usage));
  }
  usageToday() {
    const u = this.usage && this.usage.day === utcDay() ? this.usage : { ext: 0, page: 0, internal: 0, ws: 0 };
    return { day: utcDay(), worker: u.ext + u.page, durable: u.ext + u.internal + Math.ceil(u.ws / 20) };
  }

  // ---------- identity ----------
  get slug() {
    return this.meta.slug || 'main';
  }
  get isMain() {
    return this.slug === 'main';
  }
  get base() {
    return this.meta.base || '';
  }
  get logoUrl() {
    return this.meta.logoVersion ? `${this.base}/api/logo?v=${this.meta.logoVersion}` : null;
  }

  async getVapid() {
    if (!this.vapid) {
      if (this.isMain) {
        this.vapid = await generateVapidKeys();
      } else {
        // all booths share one key pair so a phone's single push subscription works everywhere
        const stub = this.env.PLATFORM.get(this.env.PLATFORM.idFromName('platform'));
        this.vapid = await (await stub.fetch('https://internal/_internal/vapid')).json();
      }
      await this.ctx.storage.put('vapid', this.vapid);
    }
    return { ...this.vapid, subject: this.env.VAPID_SUBJECT || 'mailto:queue@example.com' };
  }

  // ---------- helpers ----------
  waiting() {
    return [...this.tickets.values()].filter((t) => t.status === 'waiting').sort((a, b) => a.number - b.number);
  }
  aheadOf(t) {
    return this.waiting().filter((w) => w.number < t.number).length;
  }
  saveMeta() {
    return this.ctx.storage.put('meta', this.meta);
  }
  saveTicket(t) {
    return this.ctx.storage.put('t:' + t.id, t);
  }

  /** Minutes per group: measured from the actual pace of recent calls, else the manual setting. */
  minutesPerGroup() {
    if (!this.meta.autoEta) return this.meta.avgMinutes;
    const now = Date.now();
    const times = [...this.tickets.values()]
      .map((t) => t.firstCalledAt)
      .filter((x) => x && now - x < 90 * MIN)
      .sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < times.length; i++) {
      const d = (times[i] - times[i - 1]) / MIN;
      if (d > 0 && d <= 30) gaps.push(d); // longer gaps are breaks, not service time
    }
    if (gaps.length < 3) return this.meta.avgMinutes;
    const recent = gaps.slice(-6);
    const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
    return Math.min(60, Math.max(0.5, Math.round(avg * 10) / 10));
  }

  publicTicket(t) {
    const ahead = t.status === 'waiting' ? this.aheadOf(t) : 0;
    const mpg = this.minutesPerGroup();
    return {
      id: t.id,
      number: t.number,
      code: t.code,
      items: t.items || [],
      status: t.status,
      ahead,
      estimatedMinutes: Math.round(ahead * mpg),
      createdAt: t.createdAt,
      calledAt: t.calledAt || null,
      hasPush: Boolean(t.pushSub),
      hasDiscord: Boolean(t.discordUserId),
      discordName: t.discordName || null,
      discordChannel: this.meta.discordChannelName || null,
      discordChannelUrl: this.discordChannelUrl,
      discordDmOk: t.discordDmOk !== false,
      lang: t.lang || 'zh',
      win: this.winOf(t),
      nowServing: this.meta.nowServing,
      notifyAhead: this.meta.notifyAhead,
      boothName: this.meta.boothName,
      aheadAtJoin: t.aheadAtJoin ?? null,
      themeColor: this.meta.themeColor,
      logo: this.logoUrl,
    };
  }

  async publicConfig() {
    const vapid = await this.getVapid();
    return {
      vapidPublicKey: vapid.publicKey,
      boothName: this.meta.boothName,
      paused: this.meta.paused,
      nowServing: this.meta.nowServing,
      waiting: this.waiting().length,
      minutesPerGroup: this.minutesPerGroup(),
      notifyAhead: this.meta.notifyAhead,
      items: this.meta.items,
      itemsRequired: this.meta.itemsRequired,
      joinMode: this.meta.joinMode,
      themeColor: this.meta.themeColor,
      logo: this.logoUrl,
      discord: oauthEnabled(this.env) && this.meta.discordChannelId
        ? { enabled: true, channel: this.meta.discordChannelName, channelUrl: this.discordChannelUrl }
        : { enabled: false },
    };
  }

  adminState() {
    const m = this.meta;
    return {
      boothName: m.boothName,
      nextNumber: m.nextNumber,
      nowServing: m.nowServing,
      notifyAhead: m.notifyAhead,
      avgMinutes: m.avgMinutes,
      autoEta: m.autoEta,
      minutesPerGroup: this.minutesPerGroup(),
      noShowMinutes: m.noShowMinutes,
      autoSkip: m.autoSkip,
      joinMode: m.joinMode,
      rotateMinutes: m.rotateMinutes,
      items: m.items,
      itemsRequired: m.itemsRequired,
      paused: m.paused,
      doneCount: m.doneCount,
      pinFromEnv: Boolean(this.isMain && this.env.ADMIN_PIN),
      discordWebhookSet: Boolean(m.discordWebhook),
      discordChannel: m.discordChannelName || null,
      discordChannelUrl: this.discordChannelUrl,
      discordReady: Boolean(oauthEnabled(this.env) && m.discordChannelId),
      discordCanConnect: oauthEnabled(this.env),
      discordSource: m.discordSource || (m.discordChannelId ? 'platform' : null),
      discordGuildName: m.discordGuildName || null,
      discordGuildConnected: Boolean(m.discordSource === 'owner' && m.discordGuildId),
      themeColor: m.themeColor,
      logo: this.logoUrl,
      draws: this.draws.slice(-20).reverse(),
      tickets: [...this.tickets.values()]
        .filter((t) => t.status !== 'done')
        .sort((a, b) => a.number - b.number)
        .map((t) => this.publicTicket(t)),
    };
  }

  // ---------- rotating join QR ----------
  async joinToken(offset = 0) {
    if (!this.meta.joinSecret) {
      this.meta.joinSecret = randomId(16);
      await this.saveMeta();
    }
    const period = this.meta.rotateMinutes * MIN;
    const slot = Math.floor(Date.now() / period) + offset;
    return { token: await hmacToken(this.meta.joinSecret, String(slot)), expiresAt: (slot + 1) * period };
  }
  async validJoinToken(k) {
    if (typeof k !== 'string' || !k) return false;
    // the current and the previous code both work, so a guest who scans just before it changes is fine
    return k === (await this.joinToken(0)).token || k === (await this.joinToken(-1)).token;
  }

  // ---------- notifications: web push + Discord DM ----------
  /** Notify a guest on every channel they turned on. True when at least one was delivered. */
  async push(t, payload) {
    const [web, dc] = await Promise.all([this.webPush(t, payload), this.discordDm(t, payload)]);
    return web || dc;
  }
  /** Notify a linked guest: @mention in the booth's channel (falls back to a DM). */
  async discordDm(t, payload) {
    if (!t.discordUserId || !discordEnabled(this.env)) return false;
    let r;
    if (this.meta.discordChannelId) {
      r = await sendChannel(this.env, this.meta.discordChannelId, `<@${t.discordUserId}> **${payload.title}**\n${payload.body}`, t.discordUserId);
    } else {
      const link = this.meta.origin ? `\n${this.meta.origin}${payload.url || this.ticketUrl(t)}` : '';
      r = await sendDm(this.env, t.discordUserId, `**${payload.title}**\n${payload.body}${link}`);
    }
    if (!r.ok) console.log(`discord notify failed ${this.slug} #${t.number}: ${r.status}`);
    if (t.discordDmOk !== r.ok) {
      t.discordDmOk = r.ok;
      await this.saveTicket(t);
    }
    return r.ok;
  }
  /** Announce in the booth's Discord channel without pinging anyone (for staff). */
  async channelPost(text) {
    if (this.meta.discordChannelId && discordEnabled(this.env)) return (await sendChannel(this.env, this.meta.discordChannelId, text)).ok;
    return this.meta.discordWebhook ? postWebhook(this.meta.discordWebhook, text) : false;
  }
  get discordChannelUrl() {
    return this.meta.discordGuildId && this.meta.discordChannelId
      ? `https://discord.com/channels/${this.meta.discordGuildId}/${this.meta.discordChannelId}`
      : null;
  }
  async webPush(t, payload) {
    if (!t.pushSub) return false;
    try {
      const r = await sendWebPush(t.pushSub, payload, await this.getVapid());
      if (r.gone) {
        t.pushSub = null;
        await this.saveTicket(t);
      } else if (!r.ok) console.log(`push failed ${this.slug} #${t.number}: ${r.status}`);
      return r.ok;
    } catch (e) {
      console.log(`push error ${this.slug} #${t.number}: ${e.message}`);
      return false;
    }
  }
  ticketUrl(t) {
    return `${this.base}/?t=${t.id}`;
  }
  notifyCalled(t) {
    const L = textFor(t);
    return this.push(t, {
      title: L.called(t.number),
      body: L.calledBody(itemsText(t.items), this.meta.boothName),
      tag: `called-${t.id}`,
      url: this.ticketUrl(t),
      requireInteraction: true,
    });
  }
  notifySkipped(t) {
    if (!t.discordUserId) this.ctx.waitUntil(this.channelPost(`⏭ ${this.meta.boothName} ${t.number} 號過號`));
    return this.push(t, {
      title: textFor(t).skipped(t.number),
      body: textFor(t).skippedBody(),
      tag: `skip-${t.id}`,
      url: this.ticketUrl(t),
    });
  }
  nearReminders() {
    const jobs = [];
    this.waiting().forEach((t, idx) => {
      if (!t.notifiedNear && idx <= this.meta.notifyAhead) {
        t.notifiedNear = true;
        jobs.push(this.saveTicket(t));
        jobs.push(
          this.push(t, {
            title: textFor(t).near(t.number),
            body: textFor(t).nearBody(idx),
            tag: `near-${t.id}`,
            url: this.ticketUrl(t),
          })
        );
      }
    });
    return jobs;
  }

  async changed(extraJobs = []) {
    const jobs = [this.saveMeta(), ...this.nearReminders(), ...extraJobs, this.scheduleAlarm()];
    this.broadcast();
    await Promise.allSettled(jobs);
  }

  broadcast() {
    let config = null;
    let admin = null;
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const configMsg = () => this.publicConfig().then((c) => JSON.stringify({ type: 'config', data: c }));
    for (const ws of sockets) {
      const [tag] = this.ctx.getTags(ws);
      try {
        if (tag === 'admin') ws.send((admin ??= JSON.stringify({ type: 'admin', data: this.adminState() })));
        else if (tag && tag.startsWith('t:')) {
          const t = this.tickets.get(tag.slice(2));
          ws.send(t ? JSON.stringify({ type: 'ticket', data: this.publicTicket(t) }) : JSON.stringify({ type: 'gone' }));
        } else {
          (config ??= configMsg()).then((msg) => { try { ws.send(msg); } catch (e) {} });
        }
      } catch (e) { /* socket closing */ }
    }
  }

  // ---------- no-show auto skip (Durable Object alarm) ----------
  async scheduleAlarm() {
    const called = [...this.tickets.values()].filter((t) => t.status === 'called');
    if (!this.meta.autoSkip || !called.length) return this.ctx.storage.deleteAlarm();
    const due = Math.min(...called.map((t) => t.calledAt)) + this.meta.noShowMinutes * MIN;
    return this.ctx.storage.setAlarm(Math.max(due, Date.now() + 1000));
  }
  async alarm() {
    if (!this.meta.autoSkip) return;
    const now = Date.now();
    const jobs = [];
    for (const t of this.tickets.values()) {
      if (t.status === 'called' && now - t.calledAt >= this.meta.noShowMinutes * MIN) {
        t.status = 'skipped';
        t.autoSkipped = true;
        jobs.push(this.saveTicket(t), this.notifySkipped(t));
      }
    }
    await this.changed(jobs);
  }

  // ---------- auth ----------
  checkPin(pin) {
    return this.guard.check(pin, { envPin: this.isMain ? this.env.ADMIN_PIN : null, auth: this.auth });
  }
  pinConfigured() {
    return Boolean((this.isMain && this.env.ADMIN_PIN) || this.auth);
  }
  async setPin(pin) {
    this.auth = await PinGuard.make(pin);
    await this.ctx.storage.put('auth', this.auth);
  }

  // ---------- WebSocket (hibernation API) ----------
  async webSocketMessage(ws, msg) {
    this.count('ws');
    if (msg === 'ping') ws.send('pong');
  }
  async webSocketClose(ws, code) {
    try { ws.close(code, 'bye'); } catch (e) {}
  }

  // ---------- HTTP ----------
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path.startsWith('/_internal/')) {
      this.count('internal');
      return this.internal(path.slice(11), await readJson(request));
    }
    this.count('ext');
    // the guest / owner page itself also went through the Worker before calling us
    if ((path === '/api/config' || path === '/api/admin/status') && method === 'GET') this.count('page');
    const addressedAs = request.headers.get('x-booth');
    // a booth that was never created on the platform (or was deleted) does not exist
    if (addressedAs !== 'main' && !this.meta.initialized) return err('找不到這個攤位', 404);

    if (path === '/api/ws') return this.openSocket(request, url);
    if (path === '/manifest.webmanifest') return this.manifest(url);

    const body = await readJson(request);
    if (this.meta.origin !== url.origin && /^https:/.test(url.origin)) {
      this.meta.origin = url.origin; // used for links in Discord messages
      await this.saveMeta();
    }

    if (path === '/api/config' && method === 'GET') return json(await this.publicConfig());
    if (path === '/api/logo' && method === 'GET') {
      const logo = await this.ctx.storage.get('logo');
      if (!logo) return err('沒有 Logo', 404);
      const bin = atob(logo.data);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new Response(bytes, { headers: { 'Content-Type': logo.type, 'Cache-Control': 'public, max-age=31536000, immutable' } });
    }

    // ----- guest -----
    if (path === '/api/tickets' && method === 'POST') return this.takeTicket(body);
    if (path === '/api/recover' && method === 'POST') return this.recover(body);

    const m = path.match(/^\/api\/tickets\/([\w-]+)(?:\/(subscribe|test-push|cancel|lang))?$/);
    if (m) {
      const t = this.tickets.get(m[1]);
      if (!t) return err('找不到這張號碼牌', 404);
      const action = m[2];
      if (!action && method === 'GET') return json(this.publicTicket(t));
      if (method !== 'POST') return err('Method not allowed', 405);
      if (action === 'subscribe') {
        const sub = body.subscription;
        if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
          return err('訂閱資料格式錯誤', 400);
        }
        t.pushSub = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
        if (LANGS.has(body.lang)) t.lang = body.lang;
        await this.saveTicket(t);
        this.broadcast();
        return json({ ok: true });
      }
      if (action === 'test-push') {
        const ok = await this.push(t, { title: textFor(t).test(), body: textFor(t).testBody(t.number), tag: `test-${t.id}` });
        return json({ ok });
      }
      if (action === 'lang') {
        if (!LANGS.has(body.lang)) return err('Unsupported language', 400);
        t.lang = body.lang;
        await this.saveTicket(t);
        return json({ ok: true });
      }
      if (action === 'cancel') {
        if (t.status !== 'done') this.meta.doneCount++;
        t.status = 'done';
        t.cancelled = true;
        t.doneAt = Date.now();
        await this.changed([this.saveTicket(t)]);
        return json(this.publicTicket(t));
      }
    }

    // ----- admin -----
    if (path === '/api/admin/status') return json({ pinConfigured: this.pinConfigured() });
    if (path === '/api/admin/setup' && method === 'POST') {
      if (this.pinConfigured()) return err('已經設定過密碼', 409);
      if (!validPin(body.pin)) return err('密碼至少 4 個字元', 400);
      await this.setPin(body.pin);
      return json({ ok: true });
    }
    if (path.startsWith('/api/admin/')) {
      const r = await this.checkPin(request.headers.get('x-admin-pin'));
      if (r !== 'ok') return pinError(r);
      return this.admin(path.slice('/api/admin'.length), method, body, url);
    }
    return err('Not found', 404);
  }

  async openSocket(request, url) {
    if (request.headers.get('Upgrade') !== 'websocket') return err('需要 WebSocket', 426);
    let tag = 'public';
    let first;
    if (url.searchParams.get('role') === 'admin') {
      const r = await this.checkPin(url.searchParams.get('pin'));
      if (r !== 'ok') return pinError(r);
      tag = 'admin';
      first = { type: 'admin', data: this.adminState() };
    } else if (url.searchParams.get('t')) {
      const t = this.tickets.get(url.searchParams.get('t'));
      if (!t) return err('找不到這張號碼牌', 404);
      tag = 't:' + t.id;
      first = { type: 'ticket', data: this.publicTicket(t) };
    } else first = { type: 'config', data: await this.publicConfig() };
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [tag]);
    pair[1].send(JSON.stringify(first));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  manifest(url) {
    const icons = (name) => [
      { src: `/icon${name}-192.png`, sizes: '192x192', type: 'image/png' },
      { src: `/icon${name}-512.png`, sizes: '512x512', type: 'image/png' },
    ];
    let m;
    if (url.searchParams.get('app') === 'admin') {
      // the stall owner's call screen, installed as its own app
      m = {
        id: `${this.base}/admin`,
        name: `${this.meta.boothName} 叫號台`,
        short_name: '攤主叫號',
        start_url: `${this.base}/admin`,
        scope: `${this.base}/admin`,
        display: 'standalone',
        background_color: '#fdf1e6',
        theme_color: '#2b211d',
        icons: icons('-admin'),
      };
    } else {
      const t = (url.searchParams.get('t') || '').replace(/[^\w-]/g, '');
      m = {
        id: `${this.base}/`,
        name: this.meta.boothName,
        short_name: '叫號',
        start_url: t ? `${this.base}/?t=${t}` : `${this.base}/`,
        scope: `${this.base}/`,
        display: 'standalone',
        background_color: '#fdf1e6',
        theme_color: this.meta.themeColor,
        icons: this.logoUrl ? [{ src: this.logoUrl, sizes: '384x384', purpose: 'any' }, ...icons('')] : icons(''),
      };
    }
    return new Response(JSON.stringify(m), { headers: { 'Content-Type': 'application/manifest+json' } });
  }

  async takeTicket(body) {
    const existing = body.existingId && this.tickets.get(body.existingId);
    if (existing && existing.status !== 'done') return json(this.publicTicket(existing));
    if (this.meta.paused) return err('目前暫停取號，請洽現場工作人員。', 403);
    if (this.meta.joinMode === 'rotating' && !(await this.validJoinToken(body.k))) {
      return err('請掃描攤位現場的 QR code 取號（QR code 會定時更換）。', 403);
    }

    // items chosen at scan time: [{ name, qty }]
    const allowed = new Set(this.meta.items);
    const items = [];
    for (const it of Array.isArray(body.items) ? body.items.slice(0, 20) : []) {
      const qty = Number(it && it.qty);
      if (it && allowed.has(it.name) && Number.isInteger(qty) && qty >= 1 && qty <= 20 && !items.some((x) => x.name === it.name)) {
        items.push({ name: it.name, qty });
      }
    }
    if (this.meta.itemsRequired && this.meta.items.length && !items.length) return err('請選擇購買的服務項目', 400);

    const t = {
      id: randomId(),
      number: this.meta.nextNumber++,
      code: randomDigits(4),
      items,
      status: 'waiting',
      createdAt: Date.now(),
      pushSub: null,
      notifiedNear: false,
      lang: LANGS.has(body.lang) ? body.lang : 'zh',
    };
    this.tickets.set(t.id, t);
    t.aheadAtJoin = this.aheadOf(t);
    if (t.aheadAtJoin <= this.meta.notifyAhead) t.notifiedNear = true; // already close: no "near" push
    await this.changed([this.saveTicket(t)]);
    return json(this.publicTicket(t), 201);
  }

  async recover(body) {
    const r = this.checkTicketCode(body.number, body.code);
    return r.ticket ? json(this.publicTicket(r.ticket)) : err(r.error, r.status);
  }

  /** Number + 4-digit code check with brute-force protection. */
  checkTicketCode(numberIn, codeIn) {
    const number = Number(numberIn);
    const code = String(codeIn || '');
    const now = Date.now();
    // brute-force protection: 5 tries per number, 50 per 10 minutes overall
    if (now - this.recoverGlobal.since > 10 * MIN) this.recoverGlobal = { count: 0, since: now };
    const f = this.recoverFails.get(number) || { count: 0, until: 0 };
    if (now < f.until || this.recoverGlobal.count >= 50) return { error: '嘗試太多次，請 10 分鐘後再試，或找現場小幫手', status: 429 };
    const t = [...this.tickets.values()].find((x) => x.number === number && x.status !== 'done');
    if (t && /^\d{4}$/.test(code) && t.code === code) {
      this.recoverFails.delete(number);
      return { ticket: t };
    }
    f.count++;
    this.recoverGlobal.count++;
    if (f.count >= 5) {
      f.count = 0;
      f.until = now + 10 * MIN;
    }
    this.recoverFails.set(number, f);
    return { error: '號碼或驗證碼不正確', status: 404 };
  }

  async admin(path, method, body, url) {
    if (path.startsWith('/discord/')) return this.ownerDiscord(path.slice(9), method, body, url);
    if (path.startsWith('/lottery/')) return this.lottery(path, method, body);
    if (path === '/state') return json(this.adminState());
    if (path === '/join') {
      const { token, expiresAt } = await this.joinToken(0);
      return json({ joinMode: this.meta.joinMode, token: this.meta.joinMode === 'rotating' ? token : null, expiresAt, rotateMinutes: this.meta.rotateMinutes });
    }
    if (path === '/export') return json(this.exportData());
    if (path === '/history' && method === 'GET') {
      const list = [...(await this.ctx.storage.list({ prefix: 'h:' })).values()]
        .map((h) => ({ id: h.id, at: h.exportedAt, firstAt: h.firstAt, count: h.tickets.filter((t) => !t.cancelled).length, served: h.tickets.filter((t) => t.status === 'done' && !t.cancelled).length }))
        .sort((a, b) => b.at - a.at);
      return json({ history: list });
    }
    const hm = path.match(/^\/history\/(\d+)(\/delete)?$/);
    if (hm) {
      const key = 'h:' + hm[1];
      if (hm[2] && method === 'POST') { await this.ctx.storage.delete(key); return json({ ok: true }); }
      const h = await this.ctx.storage.get(key);
      return h ? json(h) : err('找不到這筆紀錄', 404);
    }
    if (method !== 'POST') return err('Method not allowed', 405);

    if (path === '/call-next') {
      const next = this.waiting()[0];
      if (!next) return err('目前沒有等待中的來賓', 409);
      const pushed = this.callTicket(next);
      await this.changed([this.saveTicket(next)]);
      return json({ ticket: this.publicTicket(next), pushed: await pushed });
    }

    const m = path.match(/^\/tickets\/([\w-]+)\/(call|done|skip|requeue|restore)$/);
    if (m) {
      const t = this.tickets.get(m[1]);
      if (!t) return err('找不到這張號碼牌', 404);
      let pushed;
      switch (m[2]) {
        case 'call':
          pushed = this.callTicket(t);
          break;
        case 'done':
          if (t.status !== 'done') this.meta.doneCount++;
          t.status = 'done';
          t.doneAt = Date.now();
          break;
        case 'skip':
          t.status = 'skipped';
          pushed = this.notifySkipped(t);
          break;
        case 'requeue':
          t.status = 'waiting';
          t.notifiedNear = true; // already on site
          break;
        case 'restore': {
          // undo a mistaken 完成 / 過號 / 排回隊伍 (notifications already sent stay sent)
          const prev = body.status;
          if (!['waiting', 'called', 'skipped'].includes(prev)) return err('無法復原', 400);
          if (t.status === 'done' && !t.cancelled) this.meta.doneCount = Math.max(0, this.meta.doneCount - 1);
          delete t.doneAt;
          t.status = prev;
          if (prev === 'waiting') t.notifiedNear = true;
          if (prev === 'called' && !t.calledAt) t.calledAt = Date.now();
          break;
        }
      }
      await this.changed([this.saveTicket(t)]);
      return json({ ticket: this.publicTicket(t), pushed: pushed ? await pushed : undefined });
    }

    if (path === '/settings') return this.settings(body);
    if (path === '/discord-test') {
      if (!this.meta.discordChannelId && !this.meta.discordWebhook) return err('平台還沒幫你的攤位指定 Discord 頻道', 400);
      const ok = await this.channelPost(`✅ ${this.meta.boothName} 的叫號通知已連上這個頻道`);
      return ok ? json({ ok }) : err('傳送失敗，請聯絡平台管理者確認機器人能在這個頻道發言', 502);
    }

    if (path === '/push-test') {
      // 開攤前檢查: send a real push to the owner's own phone
      const sub = body.subscription;
      if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return err('訂閱資料格式錯誤', 400);
      try {
        const r = await sendWebPush(sub, { title: '推播測試成功 ✅', body: `${this.meta.boothName}：來賓被叫到號時，會收到像這樣的通知`, tag: 'owner-test', url: `${this.base}/admin` }, await this.getVapid());
        return r.ok ? json({ ok: true }) : err(`推播服務回應錯誤（${r.status}）`, 502);
      } catch (e) {
        return err('推播傳送失敗：' + e.message, 502);
      }
    }

    if (path === '/reset') {
      // keep today's numbers as a history entry before clearing
      if (this.tickets.size) {
        const snap = this.exportData();
        snap.id = String(snap.exportedAt);
        snap.firstAt = Math.min(...snap.tickets.map((t) => t.createdAt));
        if (snap.tickets.length > 3000) snap.tickets = snap.tickets.slice(-3000);
        await this.ctx.storage.put('h:' + snap.id, snap);
        const keys = [...(await this.ctx.storage.list({ prefix: 'h:' })).keys()].sort();
        if (keys.length > HISTORY_KEEP) await this.ctx.storage.delete(keys.slice(0, keys.length - HISTORY_KEEP));
      }
      const keep = Object.fromEntries(
        ['boothName', 'notifyAhead', 'avgMinutes', 'autoEta', 'noShowMinutes', 'autoSkip', 'joinMode', 'rotateMinutes', 'items', 'itemsRequired', 'joinSecret', 'slug', 'base', 'initialized', 'origin', 'discordWebhook', 'themeColor', 'logoVersion', 'discordGuildId', 'discordChannelId', 'discordChannelName', 'discordGuildName', 'discordSource']
          .filter((k) => k in this.meta)
          .map((k) => [k, this.meta[k]])
      );
      await this.ctx.storage.delete([...this.tickets.keys()].map((id) => 't:' + id));
      this.tickets.clear();
      this.meta = { ...DEFAULT_META, ...keep };
      await this.changed();
      return json(this.adminState());
    }
    return err('Not found', 404);
  }

  // ---------- 🎁 lottery: the owner draws a winner from today's tickets ----------
  get draws() {
    return this.meta.draws || [];
  }
  /** The current prize of a ticket (a forfeited win no longer counts as a win for display). */
  winOf(t) {
    const d = [...this.draws].reverse().find((x) => x.ticketId === t.id);
    if (!d) return null;
    return { id: d.id, prize: d.prize, status: d.status, deadline: d.deadline, at: d.at };
  }
  lotteryPool(f) {
    const won = new Set(this.draws.map((d) => d.ticketId)); // nobody wins twice, forfeited winners included
    return [...this.tickets.values()].filter((t) => {
      if (t.cancelled || won.has(t.id)) return false;
      if (f.scope === 'done') return t.status === 'done';
      if (f.scope === 'item') return (t.items || []).some((i) => i.name === f.item);
      return true;
    });
  }
  lotteryFilter(b) {
    const scope = ['all', 'done', 'item'].includes(b.scope) ? b.scope : 'all';
    const item = scope === 'item' ? String(b.item || '') : '';
    if (scope === 'item' && !this.meta.items.includes(item)) return { error: '請選擇要抽的服務項目' };
    return { scope, item };
  }
  async drawOnce(prize, f, claimMinutes) {
    const pool = this.lotteryPool(f);
    if (!pool.length) return { error: '沒有符合資格的來賓（已中獎的不會再抽到）' };
    const t = pool[randomIndex(pool.length)];
    const now = Date.now();
    const d = {
      id: randomId(6), at: now, prize, scope: f.scope, item: f.item, claimMinutes,
      deadline: now + claimMinutes * MIN, ticketId: t.id, number: t.number, code: t.code, items: t.items || [], status: 'pending', poolSize: pool.length,
    };
    this.meta.draws = [...this.draws, d].slice(-DRAWS_KEEP);
    await this.changed();
    // tell the winner (web push + Discord @ if linked); announce in the booth channel otherwise
    const L = textFor(t);
    const pushed = this.push(t, { title: L.won(t.number), body: L.wonBody(prize, this.meta.boothName), tag: `win-${d.id}`, url: this.ticketUrl(t), requireInteraction: true });
    if (!t.discordUserId) this.ctx.waitUntil(this.channelPost(`🎁 ${this.meta.boothName} 抽獎：**${t.number} 號**中獎（${prize}）`));
    // a few eligible numbers for the rolling animation on the owner screen
    const sample = pool.map((x) => x.number).sort(() => Math.random() - 0.5).slice(0, 30);
    return { draw: d, ticket: this.publicTicket(t), sample, pushed: await pushed };
  }
  async lottery(path, method, body) {
    if (path === '/lottery/preview' && method === 'POST') {
      const f = this.lotteryFilter(body);
      if (f.error) return json({ count: 0 });
      return json({ count: this.lotteryPool(f).length });
    }
    if (method !== 'POST') return err('Method not allowed', 405);
    if (path === '/lottery/draw') {
      const prize = String(body.prize || '').trim().slice(0, 40);
      if (!prize) return err('請輸入獎品名稱', 400);
      const f = this.lotteryFilter(body);
      if (f.error) return err(f.error, 400);
      const claimMinutes = Math.min(240, Math.max(1, Math.round(Number(body.claimMinutes) || 10)));
      const r = await this.drawOnce(prize, f, claimMinutes);
      return r.error ? err(r.error, 409) : json(r);
    }
    const m = path.match(/^\/lottery\/([\w-]+)\/(claim|unclaim|redraw|recall)$/);
    if (!m) return err('Not found', 404);
    const d = this.draws.find((x) => x.id === m[1]);
    if (!d) return err('找不到這次抽獎', 404);
    if (m[2] === 'recall') {
      // remind the winner again (push + Discord @, or a channel announcement)
      if (d.status !== 'pending') return err(d.status === 'claimed' ? '已經領獎了' : '這次已經重抽過了', 409);
      if (d.recalledAt && Date.now() - d.recalledAt < 15000) return err('剛剛已經叫過了，請稍等幾秒', 429);
      const t = this.tickets.get(d.ticketId);
      if (!t) return err('找不到這張號碼牌', 404);
      d.recalls = (d.recalls || 0) + 1;
      d.recalledAt = Date.now();
      this.meta.draws = [...this.draws];
      await this.changed();
      const L = textFor(t);
      const pushed = await this.push(t, { title: L.won(t.number), body: L.wonBody(d.prize, this.meta.boothName), tag: `win-${d.id}-${d.recalls}`, url: this.ticketUrl(t), requireInteraction: true });
      if (!t.discordUserId) this.ctx.waitUntil(this.channelPost(`📣 ${this.meta.boothName} 抽獎再次叫號：**${t.number} 號**請來領獎（${d.prize}）`));
      return json({ draw: d, pushed });
    }
    if (m[2] === 'claim' || m[2] === 'unclaim') {
      if (d.status === 'forfeited') return err('這次中獎已經重抽，不能再領取', 409);
      d.status = m[2] === 'claim' ? 'claimed' : 'pending';
      d.claimedAt = m[2] === 'claim' ? Date.now() : null;
      this.meta.draws = [...this.draws];
      await this.changed();
      return json({ draw: d });
    }
    // redraw: the winner didn't come in time
    if (d.status !== 'pending') return err(d.status === 'claimed' ? '已經領獎，不能重抽' : '這次已經重抽過了', 409);
    if (Date.now() < d.deadline) return err('還沒到領獎期限，期限過了才能重抽', 409);
    d.status = 'forfeited';
    this.meta.draws = [...this.draws];
    const r = await this.drawOnce(d.prize, { scope: d.scope, item: d.item }, d.claimMinutes);
    if (r.error) { await this.changed(); return err(r.error, 409); }
    return json(r);
  }

  exportData() {
    const tickets = [...this.tickets.values()]
      .sort((a, b) => a.number - b.number)
      .map(({ pushSub, discordUserId, discordName, ...t }) => ({ ...t, hasPush: Boolean(pushSub), hasDiscord: Boolean(discordUserId) }));
    return { boothName: this.meta.boothName, exportedAt: Date.now(), tickets, draws: this.draws };
  }

  // ---------- the stall owner's own Discord server ----------
  setDiscord(fields) {
    for (const k of ['discordGuildId', 'discordGuildName', 'discordChannelId', 'discordChannelName', 'discordSource']) {
      this.meta[k] = fields[k] ?? null;
    }
  }
  async ownerDiscord(action, method, body, url) {
    if (!oauthEnabled(this.env)) return err('平台還沒開通 Discord 功能，請聯絡平台管理者', 400);
    if (action === 'connect' && method === 'POST') {
      // Discord will only list servers this owner can manage
      const state = await makeState(this.env, this.slug, null, 'owner');
      return json({ url: botAuthorizeUrl(this.env, url.origin, state) });
    }
    const own = this.meta.discordSource === 'owner' && this.meta.discordGuildId;
    if (action === 'disconnect' && method === 'POST') {
      this.setDiscord({});
      await this.changed();
      return json(this.adminState());
    }
    if (!own) return err('請先按「連接我的 Discord 伺服器」', 400);
    if (action === 'channels' && method === 'GET') {
      const r = await guildTextChannelsResult(this.env, this.meta.discordGuildId);
      if (r.list) return json({ channels: r.list });
      if (r.status === 401) return err('讀不到頻道：平台的機器人 Token 不正確，請平台管理者重新存入 DISCORD_BOT_TOKEN', 502);
      if (r.status === 403 || r.status === 404) return err('讀不到頻道：機器人不在這個伺服器裡，請按「換成其他伺服器」重新連接', 502);
      return err(`讀不到頻道（代碼 ${r.status}），請稍後再試`, 502);
    }
    if (action === 'channel' && method === 'POST') {
      const list = (await guildTextChannels(this.env, this.meta.discordGuildId)) || [];
      const ch = list.find((c) => c.id === String(body.channelId));
      if (!ch) return err('找不到這個頻道', 400);
      this.meta.discordChannelId = ch.id;
      this.meta.discordChannelName = ch.name;
      await this.changed();
      return json(this.adminState());
    }
    if (action === 'create-channel' && method === 'POST') {
      const name = String(body.name || this.meta.boothName || 'queue').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 90);
      const ch = await createTextChannel(this.env, this.meta.discordGuildId, name);
      if (!ch) return err('建立頻道失敗，請確認機器人有「管理頻道」權限', 502);
      this.meta.discordChannelId = ch.id;
      this.meta.discordChannelName = ch.name;
      await this.changed();
      return json(this.adminState());
    }
    return err('Not found', 404);
  }

  callTicket(t) {
    t.status = 'called';
    t.calledAt = Date.now();
    t.firstCalledAt = t.firstCalledAt || t.calledAt;
    this.meta.nowServing = t.number;
    const items = itemsText(t.items);
    if (!t.discordUserId) this.ctx.waitUntil(this.channelPost(`📣 ${this.meta.boothName} 叫到 **${t.number} 號**${items ? `｜${items}` : ''}`));
    return this.notifyCalled(t);
  }

  async settings(b) {
    const m = this.meta;
    if (b.themeColor !== undefined && !HEX_RE.test(String(b.themeColor))) return err('主題色格式不對', 400);
    if (typeof b.logo === 'string' && (b.logo.length > 600_000 || !LOGO_RE.test(b.logo))) return err('Logo 圖片格式不對或太大', 400);
    if (typeof b.discordWebhook === 'string' && b.discordWebhook.trim() && !WEBHOOK_RE.test(b.discordWebhook.trim())) {
      return err('Discord Webhook 網址格式不對，請在頻道設定 → 整合 → Webhook 複製網址', 400);
    }
    if (typeof b.boothName === 'string' && b.boothName.trim()) m.boothName = b.boothName.trim().slice(0, 40);
    if (b.themeColor !== undefined) m.themeColor = String(b.themeColor).toLowerCase();
    if (typeof b.logo === 'string') {
      const [, type, data] = b.logo.match(LOGO_RE);
      await this.ctx.storage.put('logo', { type, data });
      m.logoVersion = Date.now();
    } else if (b.logo === null) {
      await this.ctx.storage.delete('logo');
      m.logoVersion = null;
    }
    if (Number.isInteger(b.notifyAhead) && b.notifyAhead >= 0 && b.notifyAhead <= 50) m.notifyAhead = b.notifyAhead;
    if (typeof b.avgMinutes === 'number' && b.avgMinutes >= 0 && b.avgMinutes <= 120) m.avgMinutes = b.avgMinutes;
    if (typeof b.autoEta === 'boolean') m.autoEta = b.autoEta;
    if (typeof b.noShowMinutes === 'number' && b.noShowMinutes >= 1 && b.noShowMinutes <= 120) m.noShowMinutes = b.noShowMinutes;
    if (typeof b.autoSkip === 'boolean') m.autoSkip = b.autoSkip;
    if (b.joinMode === 'open' || b.joinMode === 'rotating') m.joinMode = b.joinMode;
    if (Number.isInteger(b.rotateMinutes) && b.rotateMinutes >= 1 && b.rotateMinutes <= 60) m.rotateMinutes = b.rotateMinutes;
    if (Array.isArray(b.items)) {
      const names = [...new Set(b.items.map((s) => String(s).trim().slice(0, 30)).filter(Boolean))].slice(0, 12);
      m.items = names;
    }
    if (typeof b.itemsRequired === 'boolean') m.itemsRequired = b.itemsRequired;
    if (typeof b.paused === 'boolean') m.paused = b.paused;
    if (typeof b.discordWebhook === 'string') m.discordWebhook = b.discordWebhook.trim() || null;
    if (b.newPin !== undefined) {
      if (this.isMain && this.env.ADMIN_PIN) return err('密碼由 Cloudflare 環境變數 ADMIN_PIN 設定，請到後台修改', 400);
      if (!validPin(b.newPin)) return err('密碼至少 4 個字元', 400);
      await this.setPin(b.newPin);
    }
    await this.changed();
    return json(this.adminState());
  }

  // ---------- calls from the platform Durable Object ----------
  async internal(action, body) {
    if (action === 'vapid') return json(await this.getVapid());
    if (action === 'init') {
      if (this.meta.initialized) return err('攤位代碼已被使用', 409);
      this.meta.slug = body.slug;
      this.meta.base = `/b/${body.slug}`;
      this.meta.initialized = true;
      if (typeof body.name === 'string' && body.name.trim()) this.meta.boothName = body.name.trim().slice(0, 40);
      await this.saveMeta();
      return json({ ok: true });
    }
    if (action === 'discord-bind') {
      if (!this.meta.initialized && !this.isMain) return json({ message: '❌ 找不到這個攤位，請確認綁定碼。' });
      const r = this.checkTicketCode(body.number, body.code);
      if (!r.ticket) return json({ message: `❌ ${r.error}。請確認綁定碼是否正確。` });
      const t = r.ticket;
      t.discordUserId = String(body.userId || '');
      const items = itemsText(t.items);
      const ok = await this.discordDm(t, {
        title: `✅ 已綁定「${this.meta.boothName}」${t.number} 號`,
        body: (items ? `項目：${items}\n` : '') + `快輪到你和叫到號時，會在這裡私訊通知你。`,
        url: this.ticketUrl(t),
      });
      await this.saveTicket(t);
      this.broadcast();
      return json({
        message: ok
          ? `✅ 已綁定「${this.meta.boothName}」${t.number} 號，已私訊你一則確認訊息。`
          : `⚠️ 已綁定 ${t.number} 號，但機器人無法私訊你。請到伺服器名稱 → 隱私設定，開啟「允許來自伺服器成員的私人訊息」，再輸入一次指令。`,
      });
    }
    if (action === 'discord-target') return json({ guildId: this.meta.discordGuildId || null });
    if (action === 'discord-owner-guild') {
      // the owner authorised the bot on their own server
      const same = this.meta.discordSource === 'owner' && this.meta.discordGuildId === body.guildId;
      this.setDiscord({
        discordSource: 'owner',
        discordGuildId: String(body.guildId),
        discordGuildName: String(body.guildName || '').slice(0, 100),
        discordChannelId: same ? this.meta.discordChannelId : null,
        discordChannelName: same ? this.meta.discordChannelName : null,
      });
      await this.saveMeta();
      this.broadcast();
      return json({ ok: true });
    }
    if (action === 'discord-channel') {
      // set by the platform owner: which channel of the platform server this booth uses
      this.setDiscord(body.channelId ? {
        discordSource: 'platform',
        discordGuildId: String(body.guildId || ''),
        discordGuildName: String(body.guildName || '').slice(0, 100),
        discordChannelId: String(body.channelId),
        discordChannelName: String(body.channelName || '').slice(0, 100),
      } : {});
      await this.saveMeta();
      this.broadcast();
      return json({ ok: true });
    }
    if (action === 'discord-link') {
      if (!this.meta.initialized && !this.isMain) return err('找不到這個攤位', 404);
      const t = this.tickets.get(String(body.ticketId || ''));
      if (!t || t.status === 'done') return err('找不到這張號碼牌', 404);
      t.discordUserId = String(body.userId || '');
      t.discordName = String(body.name || '').slice(0, 64);
      const items = itemsText(t.items);
      const ahead = t.status === 'waiting' ? this.aheadOf(t) : 0;
      const ok = await this.discordDm(t, {
        title: `已連結「${this.meta.boothName}」${t.number} 號 ✅`,
        body: (items ? `項目：${items}\n` : '') + (t.status === 'waiting' ? `前面還有 ${ahead} 組。快輪到你和叫到號時，會在這裡 @ 你。` : '叫號時會在這裡 @ 你。') + '請不要把這個伺服器設成靜音。',
        url: this.ticketUrl(t),
      });
      await this.saveTicket(t);
      this.broadcast();
      return json({ ok: true, notified: ok, ticketId: t.id });
    }
    if (action === 'summary') {
      return json({
        boothName: this.meta.boothName,
        waiting: this.waiting().length,
        nowServing: this.meta.nowServing,
        issued: this.meta.nextNumber - 1,
        today: body.since ? [...this.tickets.values()].filter((t) => t.createdAt >= body.since && !t.cancelled).length : undefined,
        usage: this.usageToday(),
        pinConfigured: this.pinConfigured(),
        themeColor: this.meta.themeColor,
        logo: this.logoUrl,
        discordChannelId: this.meta.discordChannelId || null,
        discordChannelName: this.meta.discordChannelName || null,
        discordGuildName: this.meta.discordGuildName || null,
        discordSource: this.meta.discordSource || (this.meta.discordChannelId ? 'platform' : null),
      });
    }
    if (action === 'setpin') {
      if (!validPin(body.pin)) return err('密碼至少 4 個字元', 400);
      await this.setPin(body.pin);
      this.guard = new PinGuard();
      return json({ ok: true });
    }
    if (action === 'destroy') {
      for (const ws of this.ctx.getWebSockets()) try { ws.close(1000, 'deleted'); } catch (e) {}
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.meta = { ...DEFAULT_META };
      this.tickets = new Map();
      this.auth = null;
      this.vapid = null;
      return json({ ok: true });
    }
    return err('Not found', 404);
  }
}
