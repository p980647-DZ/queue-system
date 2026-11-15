/*
 * Discord integration
 *   - guests bind a ticket with the /叫號 slash command and get call notices by DM
 *   - booths can post call announcements to a channel webhook
 * Uses HTTP interactions (no gateway connection), so it runs on Workers.
 *
 * Settings (Cloudflare secrets / variables):
 *   DISCORD_APPLICATION_ID, DISCORD_PUBLIC_KEY, DISCORD_BOT_TOKEN  required for guest DMs
 *   DISCORD_INVITE_URL   invite link to the Discord server guests should join
 */

export const COMMAND_NAME = '叫號';
export const OPTION_NAME = '綁定碼';

const api = (env) => env.DISCORD_API_BASE || 'https://discord.com/api/v10';

export const discordEnabled = (env) => Boolean(env.DISCORD_APPLICATION_ID && env.DISCORD_PUBLIC_KEY && env.DISCORD_BOT_TOKEN);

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
  `https://discord.com/oauth2/authorize?client_id=${env.DISCORD_APPLICATION_ID}&scope=bot%20applications.commands&permissions=0`;

/** Parse a binding code like "deer-4-5103" (booth slug, ticket number, 4-digit code). */
export function parseBindCode(text) {
  const m = String(text || '').trim().toLowerCase().match(/^([a-z0-9-]+)-(\d{1,5})-(\d{4})$/);
  return m ? { slug: m[1], number: Number(m[2]), code: m[3] } : null;
}

const reply = (content) =>
  new Response(JSON.stringify({ type: 4, data: { content, flags: 64 } }), { headers: { 'Content-Type': 'application/json' } });

/** Handle POST /api/discord/interactions. `boothStub(slug)` returns the booth Durable Object. */
export async function handleInteraction(request, env, boothStub, isValidSlug) {
  if (!discordEnabled(env)) return new Response('Discord not configured', { status: 404 });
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
