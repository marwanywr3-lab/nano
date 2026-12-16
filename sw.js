/* nona service worker: offline app shell. Bump VERSION on every release. */
const VERSION = 'v44';
const SHELL = `nona-shell-${VERSION}`;
const FONTS = 'nona-fonts';
const FILES = [
  './', './index.html', './style.css', './app.js', './attach.js', './privacy.html', './s.html', './s.js', './manifest.json',
  './icon.png', './other-icon.png', './icon-192.png', './icon-maskable.png', './apple-touch-icon.png',
  './background-desktop.jpg', './background-mobile.jpg'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL)
      .then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  // Only touch our own caches: GitHub Pages sites can share one origin.
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('nona-shell-') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  // Engine requests and everything else external go straight to the network.
  if (url.origin !== self.location.origin && !isFont) return;

  e.respondWith((async () => {
    const cache = await caches.open(isFont ? FONTS : SHELL);
    if (isFont) {
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    }
    // App files: newest from the network, cached copy when offline.
    try {
      const res = await fetch(req, { cache: 'no-cache' });
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const hit = await cache.match(req, { ignoreSearch: true }) || (req.mode === 'navigate' && await cache.match('./index.html'));
      if (hit) return hit;
      throw err;
    }
  })());
});
