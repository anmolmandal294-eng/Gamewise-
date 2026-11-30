/**
 * GameWise Safe Network-First Service Worker (PWABuilder & Google Play TWA Ready)
 * - Always fetches fresh live app content from network first (never breaks live updates).
 * - Never intercepts Firebase Realtime Database, Google Auth, or third-party API calls.
 * - Shows a clean offline screen only when the user has zero internet connection.
 */
const CACHE_NAME = 'gamewise-pwa-v1';
const OFFLINE_URL = './offline.html';
const PRECACHE_ASSETS = [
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

  // Navigation requests (opening the app): Network-First, fallback to offline.html
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match(OFFLINE_URL))
    );
    return;
  }

  // Same-origin static assets (icons, manifest): Network-First with cache fallback
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
  }
});
