/* On Your Marks – the offline copy (service worker).

   - CACHE carries the build number and MUST change every build (a check holds it to the page's build stamp), so
     each build's files are saved together and old copies are cleared out when it takes over.
   - Network first for everything, falling back to the saved copy when there's no signal. Only complete, successful
     answers (200, same site) are ever saved: an interrupted or failed download must never be kept (lesson: a
     truncated page saved during a deploy once wedged an installed app for good).
   - The Worker's API (/api/…) is never saved or served from the copy: it is Mark's live data.
   - A new version installs and waits. The app offers "A new version is ready" and sends SKIP_WAITING when Mark
     taps Refresh, so nothing reloads underneath him. */

const CACHE = 'on-your-marks-v003';

/* Every file the app needs to open with no signal. A check fails if a file in public/ is missing from here
   (other than this worker itself, the font licences, robots.txt, 404.html and _headers). */
const SHELL = [
  '/',
  '/app.css',
  '/app.js',
  '/parts/account.js',
  '/parts/core.js',
  '/parts/passkey.js',
  '/parts/sample.js',
  '/parts/today.js',
  '/manifest.json',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png',
  '/fonts/barlow-condensed-latin-600-normal.woff2',
  '/fonts/barlow-condensed-latin-800-normal.woff2',
  '/fonts/inter-latin-400-normal.woff2',
  '/fonts/inter-latin-500-normal.woff2',
  '/fonts/inter-latin-600-normal.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.status === 200 && response.type === 'basic') {
          const copy = response.clone();
          const key = request.mode === 'navigate' ? '/' : request;
          caches.open(CACHE).then((cache) => cache.put(key, copy));
        }
        return response;
      })
      .catch(() =>
        caches
          .match(request.mode === 'navigate' ? '/' : request, { cacheName: CACHE })
          .then((saved) => saved || Response.error()),
      ),
  );
});
