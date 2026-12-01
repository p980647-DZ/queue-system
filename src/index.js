import { SLUG_RE, RESERVED_SLUGS } from './util.js';
import { handleInteraction, oauthEnabled, makeState, readState, authorizeUrl, completeLink } from './discord.js';

export { QueueDO } from './booth.js';
export { PlatformDO } from './platform.js';

/*
 * Routes
 *   /  (and /platform)           platform page: the owner sees and manages all booths
 *   /api/platform/*              platform API
 *   /b/<slug>/...                a booth created on the platform
 * The site root no longer hosts a booth of its own; the old root booth pages
 * redirect to the platform page. (The "main" instance still holds the shared
 * push keys.)
 * Static files in public/ are shared by every booth; pages work out their
 * booth from the URL.
 */

const notFound = () => new Response('Not found', { status: 404 });
const platformStub = (env) => env.PLATFORM.get(env.PLATFORM.idFromName('platform'));
const boothStub = (env, slug) => env.QUEUE.get(env.QUEUE.idFromName(slug));

/** Guest taps "用 Discord 接收通知": send them to Discord's authorise page. */
async function discordConnect(request, env, url, slug) {
  const back = (reason) => Response.redirect(`${url.origin}/b/${slug}/?t=${encodeURIComponent(ticketId)}&discord=${reason}`, 302);
  const ticketId = (url.searchParams.get('t') || '').replace(/[^\w-]/g, '');
  if (!oauthEnabled(env) || !ticketId) return back('off');
  return Response.redirect(authorizeUrl(env, url.origin, await makeState(env, slug, ticketId)), 302);
}

/** Discord sends the guest back here: add them to the server and link the ticket. */
async function discordCallback(request, env, url) {
  const st = oauthEnabled(env) ? await readState(env, url.searchParams.get('state')) : null;
  if (!st) return new Response('連結已過期，請回到號碼牌頁面再按一次「用 Discord 接收通知」。', { status: 400, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  const back = (reason) => Response.redirect(`${url.origin}/b/${st.slug}/?t=${encodeURIComponent(st.ticketId)}&discord=${reason}`, 302);
  if (url.searchParams.get('error') || !url.searchParams.get('code')) return back('cancel');
  const cfg = await (await platformStub(env).fetch('https://internal/_internal/discord-config')).json();
  if (!cfg.guildId) return back('off');
  const r = await completeLink(env, url.origin, url.searchParams.get('code'), cfg.guildId);
  if (r.error) return back(r.error === 'join' ? 'join' : 'fail');
  const res = await boothStub(env, st.slug).fetch('https://internal/_internal/discord-link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ticketId: st.ticketId, userId: r.userId, name: r.name }),
  });
  return back(res.ok ? 'ok' : 'fail');
}
const OLD_ROOT_BOOTH_PAGES = new Set(['/index.html', '/admin', '/admin.html', '/poster', '/poster.html']);

/** Pass a request to a booth, telling it which booth name it was addressed by. */
function forward(stub, request, url, path, slug) {
  const target = new URL(url);
  target.pathname = path;
  const req = new Request(target, request);
  req.headers.set('x-booth', slug);
  return stub.fetch(req);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/discord/callback') return discordCallback(request, env, url);

    if (path === '/api/discord/interactions' && request.method === 'POST') {
      return handleInteraction(
        request,
        env,
        (slug) => env.QUEUE.get(env.QUEUE.idFromName(slug)),
        (slug) => SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug)
      );
    }

    if (path.startsWith('/api/platform/')) {
      return env.PLATFORM.get(env.PLATFORM.idFromName('platform')).fetch(request);
    }

    const m = path.match(/^\/b\/([^/]+)(\/.*)?$/);
    if (m) {
      const slug = m[1];
      const rest = m[2] || '';
      if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return notFound();
      if (!rest) return Response.redirect(`${url.origin}/b/${slug}/${url.search}`, 301);
      if (rest === '/api/discord/connect') return discordConnect(request, env, url, slug);
      if (rest.startsWith('/api/') || rest === '/manifest.webmanifest') {
        return forward(env.QUEUE.get(env.QUEUE.idFromName(slug)), request, url, rest, slug);
      }
      // shared static page (/, /admin, /poster ...)
      const asset = new URL(url);
      asset.pathname = rest;
      return env.ASSETS.fetch(new Request(asset, request));
    }

    if (path === '/') return env.ASSETS.fetch(new Request(new URL('/platform', url), request));
    if (OLD_ROOT_BOOTH_PAGES.has(path)) return Response.redirect(`${url.origin}/`, 302);
    if (path.startsWith('/api/') || path === '/manifest.webmanifest') return notFound();
    return env.ASSETS.fetch(request);
  },
};
