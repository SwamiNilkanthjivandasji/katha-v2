const CACHE_NAME = 'katha-shell-v20-study';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './source-sync.js',
  './editor-tools.js',
  './personal-data.js',
  './reader-tools.js',
  './study-tools.js',
  './upgrades.css',
  './personal-data.css',
  './reader-tools.css',
  './study-tools.css',
  './manifest.webmanifest',
  './fonts/Bhujmandir-Hari.ttf',
  './fonts/Bhujmandir-Hari-B.ttf',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key.startsWith('katha-shell-') && key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  // Only cache same-origin app shell assets; let Firebase Auth/Firestore APIs go direct to network
  if (url.origin !== self.location.origin) return;

  const isCodeAsset =
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    /\.(html|js|css|webmanifest)$/i.test(url.pathname);

  if (isCodeAsset) {
    // Network-First for app code so updates apply immediately without waiting for manual cache clear
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Cache-First for static assets (fonts, icons)
  event.respondWith(
    caches.match(request).then((cached) => {
      const networkFetch = fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);

      return cached || networkFetch;
    })
  );
});
