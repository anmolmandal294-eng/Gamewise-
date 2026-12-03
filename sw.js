/**
 * GameWise Smart Service Worker v4 (Instant Smooth Splash + Immediate Updates)
 * - Always prefers fresh live index.html (with 1.4s fast timeout fallback to cache) so new updates appear right away!
 * - Strictly bypasses Firebase Realtime Database, Google Auth, and Ad scripts.
 * - Falls back to offline.html when completely offline.
 */
const CACHE_NAME = 'gamewise-pwa-v54';
const OFFLINE_URL = './offline.html';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './gamewise-sdk.js',
  './gamewise-moderation.js',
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

  // Navigation requests: Network-First with fast 1.4s cache fallback (fresh updates + zero long black wait!)
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) => {
        const netPromise = fetch(req).then((res) => {
          if (res && res.status === 200) {
            cache.put('./index.html', res.clone()).catch(() => {});
          }
          return res;
        });

        return new Promise((resolve) => {
          let settled = false;
          const finish = (res) => {
            if (!settled && res) {
              settled = true;
              resolve(res);
            }
          };

          netPromise.then(finish).catch(() => {
            cache.match('./index.html').then((c) => finish(c)).catch(() => {});
            cache.match(OFFLINE_URL).then((o) => finish(o)).catch(() => {});
          });

          setTimeout(() => {
            if (!settled) {
              cache.match('./index.html').then((c) => {
                if (c) finish(c);
              }).catch(() => {});
            }
          }, 1400);
        });
      })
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

// Focus or open GameWise when user taps an OS Notification
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) return client.focus();
      }
      if (self.clients.openWindow) return self.clients.openWindow('./');
    })
  );
});
