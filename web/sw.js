// Offline support: the app files are cached so Pocket Reader opens without internet.
// App code: network first, checked with the website each time (so updates arrive), falling back to
// the cache when offline.
// Big library files (vendor/): cache first, since they never change at the same address.
const VERSION = 'v18';
const APP = `app-${VERSION}`;
const LIBS = 'libs-v1';
const SHELL = [
  './', 'index.html', 'css/app.css', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
  'js/app.js', 'js/books.js', 'js/chapters.js', 'js/db.js', 'js/imaging.js', 'js/ocr.js', 'js/pdfdoc.js', 'js/player.js', 'js/text.js',
  'js/tts-worker.js', 'js/voices.js', 'js/voice-engine.js', 'js/encode-worker.js', 'js/export.js', 'js/icons.js', 'js/version.js', 'js/music.js', 'js/music-gen.js', 'js/update.js',
  'js/ebooks.js', 'js/store.js', 'js/lookup.js', 'js/stats.js', 'js/backup.js', 'js/language.js', 'js/ambient.js', 'js/quote.js', 'js/matter.js', 'js/audiobook.js', 'js/training.js', 'js/audio-tweaks.js', 'js/characters.js',
  'js/textbook.js', 'js/review.js', 'js/translate.js', 'js/feeds.js', 'js/handoff.js', 'js/claude.js',
];

self.addEventListener('install', (e) => {
  // 'reload': straight from the website, never an older copy from the browser's cache.
  e.waitUntil(caches.open(APP).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if ((k.startsWith('app-') && k !== APP)) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.includes('/vendor/')) {
    e.respondWith((async () => {
      const cache = await caches.open(LIBS);
      const hit = await cache.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    })());
    return;
  }
  // Update checks ('no-store') go straight to the website and are never saved or answered from here.
  if (e.request.cache === 'no-store') return;
  // An update downloading ('reload') must get the new file or fail, never an old copy.
  const mustBeNew = e.request.cache === 'reload';
  e.respondWith((async () => {
    const cache = await caches.open(APP);
    try {
      // 'no-cache': ask the website whether the file changed (a quick check), so a new version is
      // never hidden behind the browser's own cache. Requests that already say how to cache keep that.
      const req = e.request.cache !== 'default' ? e.request
        : e.request.mode === 'navigate' ? new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' })
        : new Request(e.request, { cache: 'no-cache' });
      const res = await fetch(req);
      if (res.ok) cache.put(e.request, res.clone());
      return res;
    } catch (err) {
      if (mustBeNew) return Response.error();
      return (await cache.match(e.request)) || (await cache.match(e.request, { ignoreSearch: true })) ||
        (await cache.match('index.html'));
    }
  })());
});
