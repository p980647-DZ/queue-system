import { DurableObject } from 'cloudflare:workers';
import { json, err, readJson, PinGuard, validPin, pinError, SLUG_RE, RESERVED_SLUGS } from './util.js';
import { discordEnabled, registerCommands, botInviteUrl } from './discord.js';

/*
 * Platform registry: the deployment owner creates and manages booths here
 * (from /platform). Each booth is its own QueueDO instance at /b/<slug>/.
 */
export class PlatformDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.env = env;
    this.guard = new PinGuard();
    ctx.blockConcurrencyWhile(async () => {
      this.auth = (await ctx.storage.get('auth')) || null;
      this.booths = (await ctx.storage.get('booths')) || {}; // slug -> { name, createdAt }
      this.vapid = (await ctx.storage.get('vapid')) || null;
    });
  }

  booth(slug) {
    return this.env.QUEUE.get(this.env.QUEUE.idFromName(slug));
  }
  async call(slug, action, body) {
    const res = await this.booth(slug).fetch(`https://internal/_internal/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  }

  async getVapid() {
    if (!this.vapid) {
      // adopt the original booth's keys so existing push subscriptions keep working
      this.vapid = (await this.call('main', 'vapid')).data;
      await this.ctx.storage.put('vapid', this.vapid);
    }
    return this.vapid;
  }

  pinConfigured() {
    return Boolean(this.env.PLATFORM_PIN || this.auth);
  }
  saveBooths() {
    return this.ctx.storage.put('booths', this.booths);
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const method = request.method;
    const body = await readJson(request);

    if (path === '/_internal/vapid') return json(await this.getVapid());

    if (path === '/api/platform/status') return json({ pinConfigured: this.pinConfigured() });
    if (path === '/api/platform/setup' && method === 'POST') {
      if (this.pinConfigured()) return err('已經設定過平台密碼', 409);
      if (!validPin(body.pin)) return err('密碼至少 4 個字元', 400);
      this.auth = await PinGuard.make(body.pin);
      await this.ctx.storage.put('auth', this.auth);
      return json({ ok: true });
    }

    const r = await this.guard.check(request.headers.get('x-platform-pin'), { envPin: this.env.PLATFORM_PIN, auth: this.auth });
    if (r !== 'ok') return pinError(r);

    if (path === '/api/platform/booths' && method === 'GET') {
      const slugs = Object.keys(this.booths);
      const summaries = await Promise.all(slugs.map((s) => this.call(s, 'summary').catch(() => ({ data: {} }))));
      const list = slugs
        .map((slug, i) => ({ slug, createdAt: this.booths[slug].createdAt, ...summaries[i].data, name: summaries[i].data.boothName || this.booths[slug].name }))
        .sort((a, b) => b.createdAt - a.createdAt);
      return json({ booths: list });
    }

    if (path === '/api/platform/booths' && method === 'POST') {
      const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : '';
      if (!name) return err('請輸入攤位名稱', 400);
      let slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
      if (slug) {
        if (!SLUG_RE.test(slug)) return err('攤位代碼只能用小寫英文、數字和 -，2～30 個字', 400);
        if (RESERVED_SLUGS.has(slug) || this.booths[slug]) return err('這個攤位代碼已被使用', 409);
      } else {
        do slug = Math.random().toString(36).slice(2, 8);
        while (this.booths[slug] || RESERVED_SLUGS.has(slug));
      }
      const res = await this.call(slug, 'init', { slug, name });
      if (!res.ok) return err(res.data.error || '建立失敗', res.status);
      this.booths[slug] = { name, createdAt: Date.now() };
      await this.saveBooths();
      return json({ slug, name }, 201);
    }

    const m = path.match(/^\/api\/platform\/booths\/([a-z0-9-]+)\/(delete|pin)$/);
    if (m && method === 'POST') {
      const slug = m[1];
      if (!this.booths[slug]) return err('找不到這個攤位', 404);
      if (m[2] === 'delete') {
        await this.call(slug, 'destroy');
        delete this.booths[slug];
        await this.saveBooths();
        return json({ ok: true });
      }
      const res = await this.call(slug, 'setpin', { pin: body.pin });
      return res.ok ? json({ ok: true }) : err(res.data.error || '設定失敗', res.status);
    }

    if (path === '/api/platform/discord' && method === 'GET') {
      const on = discordEnabled(this.env);
      return json({
        enabled: on,
        serverInvite: this.env.DISCORD_INVITE_URL || '',
        botInvite: on ? botInviteUrl(this.env) : '',
        interactionsUrl: new URL('/api/discord/interactions', request.url).toString(),
        commandsRegistered: Boolean(await this.ctx.storage.get('discordCommands')),
      });
    }
    if (path === '/api/platform/discord/register' && method === 'POST') {
      if (!discordEnabled(this.env)) return err('還沒設定 Discord 的三組資料', 400);
      const r = await registerCommands(this.env);
      if (!r.ok) return err(`註冊指令失敗（${r.status}），請確認 Bot Token 和 Application ID 正確`, 502);
      await this.ctx.storage.put('discordCommands', Date.now());
      return json({ ok: true });
    }

    if (path === '/api/platform/password' && method === 'POST') {
      if (this.env.PLATFORM_PIN) return err('平台密碼由 Cloudflare 環境變數 PLATFORM_PIN 設定', 400);
      if (!validPin(body.newPin)) return err('密碼至少 4 個字元', 400);
      this.auth = await PinGuard.make(body.newPin);
      await this.ctx.storage.put('auth', this.auth);
      return json({ ok: true });
    }

    return err('Not found', 404);
  }
}
