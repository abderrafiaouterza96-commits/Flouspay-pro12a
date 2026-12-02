/**
 * FlousPay v12.0 — Service Worker (Offline-First PWA)
 * Flat root structure; pre-caches all 14 local ESM/asset files + external CDN libraries.
 */

const CACHE_NAME = 'flouspay-v12.0';

const LOCAL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './constants.js',
  './crypto.js',
  './db.js',
  './finance.js',
  './sync.js',
  './locales.json',
  './i18n.js',
  './charts.js',
  './app.js'
];

// External CDN libraries required for 100% cold offline boot
const CDN_ASSETS = [
  'https://unpkg.com/dexie@4.0.10/dist/dexie.mjs',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js',
  'https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs'
];

// Hostnames whose responses are static CDN script/module assets safe for Cache-First
const CDN_SCRIPT_HOSTS = new Set([
  'unpkg.com',
  'www.gstatic.com',
  'cdn.sheetjs.com',
  'cdn.jsdelivr.net',
  'cdnjs.cloudflare.com'
]);

// Firebase API / Auth / Storage / Google Identity data endpoints: strictly Network-Only
const NETWORK_ONLY_HOSTS = new Set([
  'firestore.googleapis.com',
  'firebasestorage.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'firebase.googleapis.com',
  'apis.google.com',
  'accounts.google.com',
  'oauth2.googleapis.com',
  'www.googleapis.com'
]);

function isNetworkOnlyRequest(url) {
  if (NETWORK_ONLY_HOSTS.has(url.hostname)) return true;
  if (url.hostname.endsWith('.firebaseio.com')) return true;
  if (url.hostname.endsWith('.cloudfunctions.net')) return true;
  if (url.hostname.endsWith('.run.app') && url.pathname.startsWith('/api')) return true;
  return false;
}

function isCacheableCdnRequest(url) {
  return CDN_SCRIPT_HOSTS.has(url.hostname);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);

    // Pre-cache all 14 local flat files individually so one missing file during staged rollout won't abort SW install
    await Promise.allSettled(
      LOCAL_ASSETS.map(async (assetUrl) => {
        try {
          const req = new Request(assetUrl, { cache: 'reload' });
          const res = await fetch(req);
          if (res && res.ok) {
            await cache.put(assetUrl, res.clone());
          }
        } catch (_err) {
          // Best-effort during install; runtime Cache-First will still populate if reachable
        }
      })
    );

    // Pre-cache external CDN ESM libraries with CORS mode
    await Promise.allSettled(
      CDN_ASSETS.map(async (cdnUrl) => {
        try {
          const req = new Request(cdnUrl, { mode: 'cors', credentials: 'omit' });
          const res = await fetch(req);
          if (res && (res.ok || res.type === 'opaque')) {
            await cache.put(req, res.clone());
          }
        } catch (_err) {
          // Offline during install or CDN transient error
        }
      })
    );

    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key !== CACHE_NAME)
        .map((key) => caches.delete(key))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

async function cacheFirst(request, { allowNavigationFallback = false } = {}) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) {
    return cached;
  }

  try {
    const networkResponse = await fetch(request);
    if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
      cache.put(request, networkResponse.clone()).catch(() => {});
    }
    return networkResponse;
  } catch (err) {
    if (allowNavigationFallback && request.mode === 'navigate') {
      const shell = await cache.match('./index.html', { ignoreSearch: true })
        || await cache.match('./', { ignoreSearch: true });
      if (shell) return shell;
    }
    throw err;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch (_err) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Keep Firebase API, Firestore, Auth, and Storage data calls strictly Network-Only
  if (isNetworkOnlyRequest(url)) {
    return;
  }

  // Same-origin local flat files: Cache-First with offline shell fallback for navigations
  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request, { allowNavigationFallback: true }));
    return;
  }

  // External CDN ESM libraries (Dexie, Firebase 10.14.1 ESM, SheetJS): Cache-First
  if (isCacheableCdnRequest(url)) {
    event.respondWith(cacheFirst(request, { allowNavigationFallback: false }));
  }
});
