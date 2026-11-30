/**
 * GameWise Instant-Load Service Worker v2 (Zero Black-Screen Launch)
 * - Serves cached index.html immediately at 0ms so the Animated Logo Splash appears right away.
 * - Silently fetches fresh index.html in the background so live updates always apply cleanly.
 * - Strictly bypasses Firebase Realtime Database, Google Auth, and external API calls.
 * - Falls back to offline.html when completely offline.
 */
const CACHE_NAME = 'gamewise-pwa-v2';
const OFFLINE_URL = './offline.html';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './offline.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  // Strictly bypass Firebase, Google Auth, Analytics, and external APIs
  const bypassHosts = [
    'firebaseio.com',
    'googleapis.com',
    'gstatic.com',
    'firebaseapp.com',
    'accounts.google.com',
    'google.com',
    'googletagmanager.com'
  ];
  if (bypassHosts.some((h) => url.hostname.endsWith(h))) {
    return;
  }

  // Navigation requests (opening the app): Instant Stale-While-Revalidate
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match('./index.html').then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (res && res.status === 200) {
                cache.put('./index.html', res.clone()).catch(() => {});
              }
              return res;
            })
            .catch(() => cached || cache.match(OFFLINE_URL));
          return cached || networkFetch;
        })
      )
    );
    return;
  }

  // Same-origin static assets: Stale-While-Revalidate
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          const networkFetch = fetch(req)
            .then((res) => {
              if (res && res.status === 200 && res.type === 'basic') {
                cache.put(req, res.clone()).catch(() => {});
              }
              return res;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
  }
});
