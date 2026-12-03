/**
 * GameWise Smart Service Worker v55 (Network-First for HTML/CSS/JS — Zero Cache Mismatch!)
 * - Always fetches fresh index.html, styles.css, app.js, gamewise-sdk.js, and gamewise-moderation.js first
 *   (with 1.4s fast timeout fallback to cache) so HTML and JS NEVER go out of sync!
 * - Strictly bypasses Firebase Realtime Database, Google Auth, and Ad scripts.
 */
const CACHE_NAME = 'gamewise-pwa-v55';
const OFFLINE_URL = './offline.html';
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './styles.css?v=55',
  './app.js?v=55',
  './gamewise-sdk.js',
  './gamewise-moderation.js?v=55',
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

function networkFirstWithFastFallback(req, cacheKey) {
  return caches.open(CACHE_NAME).then((cache) => {
    const netPromise = fetch(req).then((res) => {
      if (res && res.status === 200) {
        cache.put(cacheKey || req, res.clone()).catch(() => {});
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
        cache.match(cacheKey || req).then((c) => finish(c)).catch(() => {});
        if (cacheKey === './index.html') {
          cache.match(OFFLINE_URL).then((o) => finish(o)).catch(() => {});
        }
      });

      setTimeout(() => {
        if (!settled) {
          cache.match(cacheKey || req).then((c) => {
            if (c) finish(c);
          }).catch(() => {});
        }
      }, 1400);
    });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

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

  if (req.mode === 'navigate') {
    event.respondWith(networkFirstWithFastFallback(req, './index.html'));
    return;
  }

  if (url.origin === self.location.origin) {
    const p = url.pathname || '';
    if (p.endsWith('.js') || p.endsWith('.css') || p.endsWith('.html')) {
      event.respondWith(networkFirstWithFastFallback(req, null));
      return;
    }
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
