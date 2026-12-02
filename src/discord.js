/*
 * Discord integration
 *   - guests bind a ticket with the /叫號 slash command and get call notices by DM
 *   - booths can post call announcements to a channel webhook
 * Uses HTTP interactions (no gateway connection), so it runs on Workers.
 *
 * Main flow: the platform owner runs ONE Discord server with a channel per
 * booth. A guest taps "用 Discord 接收通知" on their ticket, authorises once
 * (OAuth2: identify + guilds.join), is added to the server automatically and
 * linked to the ticket; calls then @mention them in the booth's channel, so
 * the phone notifies even when locked.
 *
 * Settings (Cloudflare secrets):
 *   DISCORD_APPLICATION_ID, DISCORD_BOT_TOKEN, DISCORD_CLIENT_SECRET  required
 *   DISCORD_PUBLIC_KEY   optional, only for the older /叫號 slash command
 */

export const COMMAND_NAME = '叫號';
export const OPTION_NAME = '綁定碼';

const api = (env) => env.DISCORD_API_BASE || 'https://discord.com/api/v10';

/** Bot can post / DM. */
export const discordEnabled = (env) => Boolean(env.DISCORD_APPLICATION_ID && env.DISCORD_BOT_TOKEN);
/** Guests can link with "用 Discord 接收通知". */
export const oauthEnabled = (env) => Boolean(discordEnabled(env) && env.DISCORD_CLIENT_SECRET);
/** Older /叫號 slash command. */
export const interactionsEnabled = (env) => Boolean(discordEnabled(env) && env.DISCORD_PUBLIC_KEY);

// View Channels + Send Messages + Create Invite (needed to add guests) + Manage Channels (create booth channels)
export const BOT_PERMISSIONS = 1024 + 2048 + 1 + 16;

export const WEBHOOK_RE = /^https:\/\/(?:canary\.|ptb\.)?(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/;

function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/** Verify Discord's Ed25519 request signature. Returns the raw body when valid, else null. */
export async function verifyInteraction(request, publicKey) {
  const sig = request.headers.get('X-Signature-Ed25519');
  const ts = request.headers.get('X-Signature-Timestamp');
  const body = await request.text();
  if (!sig || !ts || !/^[0-9a-f]+$/i.test(sig) || !/^[0-9a-f]{64}$/i.test(publicKey)) return null;
  try {
    const key = await crypto.subtle.importKey('raw', hexToBytes(publicKey), { name: 'Ed25519' }, false, ['verify']);
    const ok = await crypto.subtle.verify('Ed25519', key, hexToBytes(sig), new TextEncoder().encode(ts + body));
    return ok ? body : null;
  } catch (e) {
    return null;
  }
}

async function call(env, method, path, body) {
  return fetch(api(env) + path, {
    method,
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** Post in a channel; `mention` = user id to ping (only that user is notified). */
export async function sendChannel(env, channelId, content, mention) {
  try {
    const res = await call(env, 'POST', `/channels/${channelId}/messages`, {
      content,
      allowed_mentions: mention ? { users: [mention] } : { parse: [] },
    });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    return { ok: false, status: 0 };
  }
}

export async function botGuilds(env) {
  const res = await call(env, 'GET', '/users/@me/guilds');
  return res.ok ? (await res.json()).map((g) => ({ id: g.id, name: g.name })) : null;
}
/** Like guildTextChannels, but says why it failed: 401 = bad bot token, 403/404 = bot not in server. */
export async function guildTextChannelsResult(env, guildId) {
  const res = await call(env, 'GET', `/guilds/${guildId}/channels`);
  if (!res.ok) {
    console.log(`discord list channels failed: ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
    return { status: res.status };
  }
  const list = (await res.json()).filter((c) => c.type === 0).sort((a, b) => a.position - b.position).map((c) => ({ id: c.id, name: c.name }));
  return { list };
}

export async function guildTextChannels(env, guildId) {
  const res = await call(env, 'GET', `/guilds/${guildId}/channels`);
  if (!res.ok) return null;
  return (await res.json())
    .filter((c) => c.type === 0)
    .sort((a, b) => a.position - b.position)
    .map((c) => ({ id: c.id, name: c.name }));
}
export async function createTextChannel(env, guildId, name) {
  const res = await call(env, 'POST', `/guilds/${guildId}/channels`, { name, type: 0 });
  return res.ok ? (({ id, name: n }) => ({ id, name: n }))(await res.json()) : null;
}

// ---------- guest linking (OAuth2) ----------
export const redirectUri = (origin) => `${origin}/api/discord/callback`;

async function hmacB64(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
  let s = '';
  for (const b of sig) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const b64 = (str) => btoa(unescape(encodeURIComponent(str))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (str) => decodeURIComponent(escape(atob(str.replace(/-/g, '+').replace(/_/g, '/'))));

/**
 * Signed, short-lived state so the callback knows what it is finishing:
 *   guest linking a ticket  -> makeState(env, slug, ticketId)
 *   owner connecting server -> makeState(env, slug, null, 'owner')
 */
export async function makeState(env, slug, ticketId, kind) {
  const body = b64(JSON.stringify({ k: kind || 'guest', s: slug, t: ticketId || null, e: Date.now() + 15 * 60_000 }));
  return `${body}.${await hmacB64(env.DISCORD_CLIENT_SECRET, body)}`;
}
export async function readState(env, state) {
  const [body, sig] = String(state || '').split('.');
  if (!body || !sig || sig !== (await hmacB64(env.DISCORD_CLIENT_SECRET, body))) return null;
  try {
    const d = JSON.parse(unb64(body));
    return d.e > Date.now() ? { kind: d.k || 'guest', slug: d.s, ticketId: d.t } : null;
  } catch (e) {
    return null;
  }
}

export function authorizeUrl(env, origin, state) {
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', env.DISCORD_APPLICATION_ID);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', redirectUri(origin));
  u.searchParams.set('scope', 'identify guilds.join');
  u.searchParams.set('state', state);
  return u.toString();
}

/** Owner adds the bot to their own server (Discord shows only servers they manage). */
export function botAuthorizeUrl(env, origin, state) {
  const u = new URL('https://discord.com/oauth2/authorize');
  u.searchParams.set('client_id', env.DISCORD_APPLICATION_ID);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('redirect_uri', redirectUri(origin));
  // "guilds" lets us double-check the chosen server if Discord's token reply leaves it out
  u.searchParams.set('scope', 'bot guilds');
  u.searchParams.set('permissions', String(BOT_PERMISSIONS));
  u.searchParams.set('state', state);
  return u.toString();
}

/**
 * Finish the owner's bot authorisation. The server comes from Discord's token
 * response (not the URL), so nobody can claim a server they don't manage.
 */
/** Turn a failed token exchange into a reason the owner screen can explain. */
async function tokenError(res) {
  const body = await res.text().catch(() => '');
  let code = '';
  try { code = JSON.parse(body).error || ''; } catch (e) {}
  console.log(`discord token exchange failed: ${res.status} ${body.slice(0, 300)}`);
  if (code === 'invalid_client' || res.status === 401) return { error: 'secret', status: res.status };
  if (code === 'invalid_grant') return { error: 'grant', status: res.status };
  return { error: 'token', status: res.status };
}

export async function completeBotAuth(env, origin, code, urlGuildId) {
  const tok = await fetch(api(env) + '/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_APPLICATION_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(origin),
    }),
  });
  if (!tok.ok) return tokenError(tok);
  const data = await tok.json();
  if (data.guild && data.guild.id) return { guildId: String(data.guild.id), guildName: String(data.guild.name || '') };
  // fallback: confirm with the owner's own server list that they manage the server they picked
  if (urlGuildId && data.access_token) {
    const res = await fetch(api(env) + '/users/@me/guilds', { headers: { Authorization: `Bearer ${data.access_token}` } });
    if (res.ok) {
      const g = (await res.json()).find((x) => String(x.id) === String(urlGuildId));
      const MANAGE_GUILD = 0x20n, ADMINISTRATOR = 0x8n;
      if (g && (g.owner || (BigInt(g.permissions || 0) & (MANAGE_GUILD | ADMINISTRATOR)))) {
        return { guildId: String(g.id), guildName: String(g.name || '') };
      }
    }
  }
  console.log(`discord bot auth: no server in reply (scope=${data.scope || ''})`);
  return { error: 'guild' };
}

/** Exchange the code, read the user, add them to the server. */
export async function completeLink(env, origin, code, guildId) {
  const tok = await fetch(api(env) + '/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_APPLICATION_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri(origin),
    }),
  });
  if (!tok.ok) return tokenError(tok);
  const { access_token } = await tok.json();
  const me = await fetch(api(env) + '/users/@me', { headers: { Authorization: `Bearer ${access_token}` } });
  if (!me.ok) return { error: 'user' };
  const user = await me.json();
  const join = await call(env, 'PUT', `/guilds/${guildId}/members/${user.id}`, { access_token });
  if (!(join.status === 201 || join.status === 204)) return { error: 'join', status: join.status };
  return { userId: user.id, name: user.global_name || user.username || '' };
}

/** Send a direct message. Fails with 403 when the user doesn't allow DMs from server members. */
export async function sendDm(env, userId, content) {
  try {
    const ch = await call(env, 'POST', '/users/@me/channels', { recipient_id: userId });
    if (!ch.ok) return { ok: false, status: ch.status };
    const { id } = await ch.json();
    const msg = await call(env, 'POST', `/channels/${id}/messages`, { content, allowed_mentions: { parse: [] } });
    return { ok: msg.ok, status: msg.status };
  } catch (e) {
    return { ok: false, status: 0 };
  }
}

export async function postWebhook(url, content) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    });
    return res.ok;
  } catch (e) {
    return false;
  }
}

/** Register (overwrite) the global slash command. */
export async function registerCommands(env) {
  const res = await call(env, 'PUT', `/applications/${env.DISCORD_APPLICATION_ID}/commands`, [
    {
      name: COMMAND_NAME,
      type: 1,
      description: '綁定你的號碼牌，叫號時用 Discord 私訊通知你',
      options: [{ name: OPTION_NAME, description: '號碼牌頁面上的綁定碼，例如 deer-4-5103', type: 3, required: true }],
      contexts: [0, 1],
      integration_types: [0],
    },
  ]);
  return { ok: res.ok, status: res.status, detail: res.ok ? null : await res.text().catch(() => '') };
}

export const botInviteUrl = (env) =>
  `https://discord.com/oauth2/authorize?client_id=${env.DISCORD_APPLICATION_ID}&scope=bot%20applications.commands&permissions=${BOT_PERMISSIONS}`;

/** Parse a binding code like "deer-4-5103" (booth slug, ticket number, 4-digit code). */
export function parseBindCode(text) {
  const m = String(text || '').trim().toLowerCase().match(/^([a-z0-9-]+)-(\d{1,5})-(\d{4})$/);
  return m ? { slug: m[1], number: Number(m[2]), code: m[3] } : null;
}

const reply = (content) =>
  new Response(JSON.stringify({ type: 4, data: { content, flags: 64 } }), { headers: { 'Content-Type': 'application/json' } });

/** Handle POST /api/discord/interactions. `boothStub(slug)` returns the booth Durable Object. */
export async function handleInteraction(request, env, boothStub, isValidSlug) {
  if (!interactionsEnabled(env)) return new Response('Discord not configured', { status: 404 });
  const body = await verifyInteraction(request, env.DISCORD_PUBLIC_KEY);
  if (body === null) return new Response('invalid request signature', { status: 401 });
  const i = JSON.parse(body);
  if (i.type === 1) return new Response(JSON.stringify({ type: 1 }), { headers: { 'Content-Type': 'application/json' } });
  if (i.type !== 2 || i.data?.name !== COMMAND_NAME) return reply('不支援這個指令。');

  const userId = i.member?.user?.id || i.user?.id;
  const raw = (i.data.options || []).find((o) => o.name === OPTION_NAME)?.value;
  const parsed = parseBindCode(raw);
  if (!parsed || !isValidSlug(parsed.slug)) return reply('❌ 綁定碼格式不對。請複製號碼牌頁面上的綁定碼，例如 `deer-4-5103`。');

  const res = await boothStub(parsed.slug).fetch('https://internal/_internal/discord-bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ number: parsed.number, code: parsed.code, userId }),
  });
  const data = await res.json().catch(() => ({}));
  return reply(data.message || '❌ 綁定失敗，請稍後再試。');
}
