/* Najman Dashboard — fast + offline-friendly service worker (v2).
   Goals:
   1. The app opens INSTANTLY from the phone's cache, even on a very weak or
      no network (the page used to wait for the network first).
   2. In the background it checks for a newer version and tells the page, which
      shows a small "Toleo jipya" bar so the user can reload with one tap.
   3. Libraries, fonts, logos and student photos are kept on the phone so they
      are not downloaded again on every visit.
   School DATA (fees, payments, students) always comes live from Supabase and is
   never cached here, so numbers are never stale. */

const CACHE_VERSION = 'najman-shell-v3';
const SHELL = './index.html';

const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './school-logo.png',
  './school-logo-dash.png',
  'https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.39.0/dist/umd/supabase.min.js'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_VERSION).then((cache) =>
      // add each file on its own so one failure does not lose everything
      Promise.all(CORE_ASSETS.map((u) =>
        fetch(u).then(clean).then((r) => (r && r.ok ? cache.put(u, r) : null)).catch(() => null)
      ))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_VERSION).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

function isCoreLib(url) {
  return url.hostname === 'cdnjs.cloudflare.com' || url.hostname === 'cdn.jsdelivr.net';
}
function isFont(url) {
  return url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
}
function isStaticOwn(url) {
  return url.origin === self.location.origin && /\.(png|jpg|jpeg|svg|ico|webp|json|webmanifest)$/i.test(url.pathname);
}
function isPhoto(url) {
  return /\.supabase\.co$/.test(url.hostname) && url.pathname.indexOf('/storage/v1/object/public/') === 0;
}

// A response that came through a redirect (e.g. /index.html -> /) must NOT be
// served to a page navigation: Chrome refuses it (ERR_FAILED). Rebuild it clean.
async function clean(res) {
  if (!res || !res.redirected) return res;
  const body = await res.clone().blob();
  return new Response(body, { status: 200, statusText: 'OK', headers: res.headers });
}

function storable(res) {
  return res && (res.ok || res.type === 'opaque');
}

// Serve from cache at once, refresh the cache in the background.
function staleWhileRevalidate(event, req) {
  event.respondWith(
    caches.open(CACHE_VERSION).then((cache) =>
      cache.match(req).then((cached) => {
        const network = fetch(req)
          .then((res) => { if (storable(res)) cache.put(req, res.clone()); return res; })
          .catch(() => cached);
        if (cached) { event.waitUntil(network.catch(() => null)); return cached; }
        return network;
      })
    )
  );
}

async function refreshShell() {
  try {
    const cache = await caches.open(CACHE_VERSION);
    const old = await cache.match(SHELL);
    const res0 = await fetch(SHELL, { cache: 'no-cache' });
    if (!res0 || !res0.ok) return;
    const res = await clean(res0);
    const changed = !old ||
      (old.headers.get('etag') || old.headers.get('content-length')) !==
      (res.headers.get('etag') || res.headers.get('content-length'));
    await cache.put(SHELL, res.clone());
    if (changed && old) {
      const clients = await self.clients.matchAll({ type: 'window' });
      clients.forEach((c) => c.postMessage({ type: 'najman-update' }));
    }
  } catch (e) { /* offline: nothing to do */ }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // The app page: show the cached copy immediately, update it in the background.
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match(SHELL).then(async (cached) => {
        if (cached && !cached.redirected) { event.waitUntil(refreshShell()); return cached; }
        const res = await fetch(req);
        try {
          const c = await clean(res.clone());
          if (c && c.ok) (await caches.open(CACHE_VERSION)).put(SHELL, c);
        } catch (e) {}
        return res;
      }).catch(() => fetch(req))
    );
    return;
  }

  if (isCoreLib(url) || isFont(url) || isStaticOwn(url) || isPhoto(url)) {
    staleWhileRevalidate(event, req);
    return;
  }

  // Everything else (Supabase data, SMS, etc.): live from the network.
  // (No fake/stale data is ever served for school records.)
});
