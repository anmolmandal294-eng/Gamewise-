/**
 * GameWise Smart Service Worker v62 — version-safe caching
 * Copyright (c) 2026 Arvind Kumar — GameWise Official Platform. All Rights Reserved.
 *
 * WHAT WAS WRONG IN v61 (this is what produced the "kabhi kabhi" broken screens):
 *
 * 1. `networkFirstWithFastFallback` raced the network against a 1.4s timer and
 *    resolved with the CACHED index.html when the network was slower. On mobile
 *    data / VPN a fresh index.html (v62 shell) could therefore be replaced by the
 *    previous deploy's HTML, while app.js was still requested with the NEW
 *    version query and came from the network -> HTML and JS from two different
 *    releases. Result: dead buttons, missing functions, half-initialised app.
 *    This worker never short-circuits with a timer: documents are network-first
 *    and only fall back to cache when the network actually fails.
 *
 * 2. Every navigation response was stored under the fixed key './index.html'
 *    regardless of the requested URL/version, so old and new shells overwrote
 *    each other and a stale shell could be served forever.
 *
 * 3. `cache.addAll(PRECACHE_ASSETS)` is all-or-nothing: one missing file (e.g.
 *    gamewise-sdk.js, icons/icon-192.png) rejected the whole install, so the PWA
 *    silently never installed / never updated and kept serving old assets.
 *    Precache is now per-asset (Promise.allSettled).
 *
 * 4. Third-party scripts (Cloudinary, Tailwind CDN, fonts) were cached with
 *    cache-first behaviour and could go permanently stale.
 *
 * Strategy:
 *   documents   -> network first, cache fallback, offline page last
 *   code/assets -> network first, cache fallback (never a timer)
 *   images/font -> cache first + background refresh (stale-while-revalidate)
 *   firebase / google auth / ads / analytics / cloudinary -> always network
 */

const CACHE_VERSION = 'v117';
const CACHE_NAME = 'gamewise-static-' + CACHE_VERSION;
const RUNTIME_CACHE = 'gamewise-runtime-' + CACHE_VERSION;
const OFFLINE_URL = './offline.html';

// Shell only. Large bundles (app.js) are handled at runtime so an update can
// never be blocked by one slow/big file.
const PRECACHE_ASSETS = [
  './',
  './index.html',
  './offline.html',
  './privacy.html',
  './styles.css',
  './theme-pro.css',
  './gamewise-resilience.js',
  './gw-perf.js',
  './gamewise-arbiter.js',
  './gamewise-calls.js',
  './gamewise-camera.js',
  './gamewise-typing.js',
  './gamewise-extras.css',
  './gamewise-social.js',
  './gamewise-party.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/gw-official-coin.svg'
];

const NETWORK_ONLY_HOSTS = [
  'firebaseio.com',
  'firebasedatabase.app',
  'firebaseapp.com',
  'googleapis.com',
  'gstatic.com',
  'google.com',
  'gstatic.cn',
  'accounts.google.com',
  'googletagmanager.com',
  'google-analytics.com',
  'doubleclick.net',
  'googlesyndication.com',
  'adtrafficquality.google',
  'api.cloudinary.com',
  'res.cloudinary.com',
  'cdn.tailwindcss.com'
];

function isNetworkOnly(url) {
  const host = (url.hostname || '').toLowerCase();
  return NETWORK_ONLY_HOSTS.some((h) => host === h || host.endsWith('.' + h));
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      // Per-asset: a single 404 must never break the whole install.
      Promise.allSettled(
        PRECACHE_ASSETS.map((asset) =>
          cache.add(new Request(asset, { cache: 'reload' })).catch(() => null)
        )
      )
    ).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((key) => key !== CACHE_NAME && key !== RUNTIME_CACHE)
          .map((key) => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'GW_SKIP_WAITING') {
    self.skipWaiting();
  }
  if (data.type === 'GW_CLEAR_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
  }
});

function isDocumentRequest(request, url) {
  return request.mode === 'navigate' || (request.destination === 'document') ||
    (request.headers.get('accept') || '').includes('text/html') ||
    /\/$|\.html?$/i.test(url.pathname);
}

function isCodeRequest(url) {
  return /\.(?:js|mjs|css|json|webmanifest)$/i.test(url.pathname);
}

function isAssetRequest(request, url) {
  return /\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|mp3|wav|ogg)$/i.test(url.pathname) ||
    request.destination === 'image' || request.destination === 'font';
}

function cachePut(cacheName, request, response) {
  if (!response || !response.ok || response.status === 206) return response;
  // Never cache opaque/partial/redirected cross-origin responses.
  if (response.type === 'opaque' || response.type === 'opaqueredirect') return response;
  const copy = response.clone();
  caches.open(cacheName)
    .then((cache) => cache.put(request, copy))
    .catch(() => {});
  return response;
}

function networkFirst(request, options) {
  const opts = options || {};
  const cacheName = opts.cacheName || CACHE_NAME;
  return fetch(request).then((response) => {
    if (response && response.ok) cachePut(cacheName, request, response);
    return response;
  }).catch(() =>
    caches.match(request, { ignoreSearch: Boolean(opts.ignoreSearch), cacheName })
      .then((cached) => {
        if (cached) return cached;
        if (opts.offlineFallback) {
          return caches.match(OFFLINE_URL).then((offline) => offline || Response.error());
        }
        return Response.error();
      })
  );
}

function staleWhileRevalidate(request) {
  return caches.open(RUNTIME_CACHE).then((cache) =>
    cache.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type !== 'opaque') {
            cache.put(request, response.clone()).catch(() => {});
          }
          return response;
        })
        .catch(() => cached || Response.error());
      return cached || network;
    })
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  // Let the browser handle range/media and auth-token traffic untouched.
  if (request.headers.has('range')) return;

  let url;
  try {
    url = new URL(request.url);
  } catch (e) {
    return;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  if (isNetworkOnly(url)) return;

  // Cross-origin assets (fonts, images, ads) -> stale-while-revalidate only for
  // static media, everything else straight to the network.
  if (url.origin !== self.location.origin) {
    if (isAssetRequest(request, url)) {
      event.respondWith(staleWhileRevalidate(request));
    }
    return;
  }

  if (isDocumentRequest(request, url)) {
    event.respondWith(networkFirst(request, { offlineFallback: true, ignoreSearch: false }));
    return;
  }

  if (isCodeRequest(url)) {
    // No timer, no version mixing: serve the network, cache only on failure.
    event.respondWith(networkFirst(request, { offlineFallback: false }));
    return;
  }

  if (isAssetRequest(request, url)) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  event.respondWith(networkFirst(request, { offlineFallback: false }));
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
