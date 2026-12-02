import { DurableObject } from 'cloudflare:workers';
import { json, err, readJson, PinGuard, validPin, pinError, SLUG_RE, RESERVED_SLUGS } from './util.js';
import { discordEnabled, oauthEnabled, interactionsEnabled, registerCommands, botInviteUrl, botGuilds, guildTextChannels, createTextChannel, redirectUri } from './discord.js';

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
      this.discordGuild = (await ctx.storage.get('discordGuild')) || null; // { id, name } — the platform's Discord server
      this.usage = (await ctx.storage.get('usage')) || null;
    });
  }

  /** Requests to the platform itself (page loads + API), for the usage estimate. */
  count(page) {
    const day = new Date().toISOString().slice(0, 10);
    if (!this.usage || this.usage.day !== day) this.usage = { day, req: 0, page: 0 };
    this.usage.req++;
    if (page) this.usage.page++;
    if (this.usage.req % 20 === 0) this.ctx.waitUntil(this.ctx.storage.put('usage', this.usage));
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
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const body = await readJson(request);
    this.count(path === '/api/platform/status');

    if (path === '/_internal/vapid') return json(await this.getVapid());
    if (path === '/_internal/discord-config') return json({ guildId: this.discordGuild ? this.discordGuild.id : null });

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
      const since = Number(url.searchParams.get('since')) || 0;
      const summaries = await Promise.all(slugs.map((s) => this.call(s, 'summary', { since }).catch(() => ({ data: {} }))));
      const list = slugs
        .map((slug, i) => ({ slug, createdAt: this.booths[slug].createdAt, ...summaries[i].data, name: summaries[i].data.boothName || this.booths[slug].name }))
        .sort((a, b) => b.createdAt - a.createdAt);
      // Estimate of today's use of the Cloudflare free plan (100,000 Worker requests and
      // 100,000 Durable Object requests per day, reset at 00:00 UTC).
      const day = new Date().toISOString().slice(0, 10);
      const own = this.usage && this.usage.day === day ? this.usage : { req: 0, page: 0 };
      let worker = own.req + own.page;
      let durable = own.req; // the booths count the summary calls themselves
      for (const b of list) {
        if (b.usage && b.usage.day === day) { worker += b.usage.worker; durable += b.usage.durable; }
      }
      const resetAt = Date.parse(day + 'T00:00:00Z') + 86400000;
      return json({ booths: list, usage: { worker, durable, limit: 100000, resetAt } });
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

    const m = path.match(/^\/api\/platform\/booths\/([a-z0-9-]+)\/(delete|pin|discord)$/);
    if (m && method === 'POST') {
      const slug = m[1];
      if (!this.booths[slug]) return err('找不到這個攤位', 404);
      if (m[2] === 'delete') {
        await this.call(slug, 'destroy');
        delete this.booths[slug];
        await this.saveBooths();
        return json({ ok: true });
      }
      if (m[2] === 'discord') {
        let channel = null;
        if (body.channelId) {
          if (!this.discordGuild) return err('請先選擇平台的 Discord 伺服器', 400);
          const list = (await guildTextChannels(this.env, this.discordGuild.id)) || [];
          channel = list.find((c) => c.id === String(body.channelId));
          if (!channel) return err('找不到這個頻道', 400);
        }
        await this.call(slug, 'discord-channel', channel ? { guildId: this.discordGuild.id, guildName: this.discordGuild.name, channelId: channel.id, channelName: channel.name } : {});
        return json({ ok: true, channel });
      }
      const res = await this.call(slug, 'setpin', { pin: body.pin });
      return res.ok ? json({ ok: true }) : err(res.data.error || '設定失敗', res.status);
    }

    // ----- Discord: one platform server, one channel per booth -----
    if (path === '/api/platform/discord' && method === 'GET') {
      const origin = new URL(request.url).origin;
      return json({
        botReady: discordEnabled(this.env),
        enabled: oauthEnabled(this.env),
        redirectUrl: redirectUri(origin),
        botInvite: discordEnabled(this.env) ? botInviteUrl(this.env) : '',
        guild: this.discordGuild,
        interactions: interactionsEnabled(this.env),
      });
    }
    if (path === '/api/platform/discord/guilds' && method === 'GET') {
      if (!discordEnabled(this.env)) return err('還沒存入 Discord 機器人的資料', 400);
      const list = await botGuilds(this.env);
      return list ? json({ guilds: list }) : err('讀取伺服器失敗，請確認 Bot Token 正確', 502);
    }
    if (path === '/api/platform/discord/guild' && method === 'POST') {
      const list = discordEnabled(this.env) ? await botGuilds(this.env) : null;
      const g = list && list.find((x) => x.id === String(body.id));
      if (!g) return err('找不到這個伺服器，請先把機器人邀請進去', 400);
      this.discordGuild = g;
      await this.ctx.storage.put('discordGuild', g);
      return json({ guild: g });
    }
    if (path === '/api/platform/discord/channels') {
      if (!this.discordGuild) return err('請先選擇平台的 Discord 伺服器', 400);
      if (method === 'POST') {
        const name = String(body.name || '').trim().toLowerCase().replace(/\s+/g, '-').slice(0, 90);
        if (!name) return err('請輸入頻道名稱', 400);
        const ch = await createTextChannel(this.env, this.discordGuild.id, name);
        return ch ? json({ channel: ch }) : err('建立頻道失敗，請確認機器人有「管理頻道」權限', 502);
      }
      const list = await guildTextChannels(this.env, this.discordGuild.id);
      return list ? json({ channels: list }) : err('讀取頻道失敗，請確認機器人還在伺服器裡', 502);
    }

    if (path === '/api/platform/discord/register' && method === 'POST') {
      if (!interactionsEnabled(this.env)) return err('還沒設定 DISCORD_PUBLIC_KEY', 400);
      const r = await registerCommands(this.env);
      if (!r.ok) return err(`註冊指令失敗（${r.status}）`, 502);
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
