import { SLUG_RE, RESERVED_SLUGS } from './util.js';

export { QueueDO } from './booth.js';
export { PlatformDO } from './platform.js';

/*
 * Routes
 *   /platform, /api/platform/*   platform page (create / manage booths)
 *   /b/<slug>/...                a booth created on the platform
 *   everything else              the original booth ("main"), at the site root
 * Static files in public/ are shared by every booth; pages work out their
 * booth from the URL.
 */

const notFound = () => new Response('Not found', { status: 404 });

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

    if (path.startsWith('/api/platform/')) {
      return env.PLATFORM.get(env.PLATFORM.idFromName('platform')).fetch(request);
    }

    const m = path.match(/^\/b\/([^/]+)(\/.*)?$/);
    if (m) {
      const slug = m[1];
      const rest = m[2] || '';
      if (!SLUG_RE.test(slug) || RESERVED_SLUGS.has(slug)) return notFound();
      if (!rest) return Response.redirect(`${url.origin}/b/${slug}/${url.search}`, 301);
      if (rest.startsWith('/api/') || rest === '/manifest.webmanifest') {
        return forward(env.QUEUE.get(env.QUEUE.idFromName(slug)), request, url, rest, slug);
      }
      // shared static page (/, /admin, /poster ...)
      const asset = new URL(url);
      asset.pathname = rest;
      return env.ASSETS.fetch(new Request(asset, request));
    }

    if (path.startsWith('/api/') || path === '/manifest.webmanifest') {
      return forward(env.QUEUE.get(env.QUEUE.idFromName('main')), request, url, path, 'main');
    }
    return env.ASSETS.fetch(request);
  },
};
