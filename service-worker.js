/* TANGO-CHO2 Service Worker */
const CACHE_PREFIX = 'tango-cho2-cache-';
const CACHE_NAME = `${CACHE_PREFIX}v0.42.11`;

const CORE_ASSETS = [
  "./",
  "./index.html",
  "./bank_enja.js",
  "./vocab_pool.js",
  "./style.css?v=48.0.3",
  "./tangocho2-theme.css?v=0.3.0",
  "./tangocho2-layout-fix.css?v=0.7.1",
  "./tangocho2-storage-shim.js?v=0.2.0",
  "./script.js?v=48.0.13",
  "./api-response-fix.js?v=48.0.10",
  "./tangocho2-example-sync.js?v=0.4.0",
  "./tangocho2-behavior.js?v=0.3.1",
  "./tangocho2-grammar.js?v=0.1.1",
  "./tangocho2-beginner-bank.js?v=1",
  "./tangocho2-commute.js?v=0.9.6",
  "./tangocho2-notifications.js?v=0.4.3",
  "./tangocho2-word-tap.js?v=0.2.2",
  "./tangocho2-study-time.js?v=0.2.0",
  "./tangocho2-backup.js?v=0.13.1",
  "./tangocho2-spelling.js?v=0.7.1",
  "./manifest.json",
  "./share-target.html",
  "./icons/tangocho2-cute.svg?v=0.4.0",
  "./icons/icon-192-v27.png",
  "./icons/icon-512-v27.png",
  "./icons/icon-maskable-v27.png",
  "./icons/apple-touch-icon-v27.png",
  "./data/pos_noun.txt",
  "./data/pos_verb.txt",
  "./data/pos_adj.txt",
  "./data/pos_adv.txt",
  "./data/WORDNET_LICENSE.txt"
];

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const scope = self.registration.scope;
    await cache.addAll(CORE_ASSETS.map(asset => new Request(new URL(asset, scope).href, {credentials:"omit",cache:"reload"})));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => (k.startsWith(CACHE_PREFIX) && k !== CACHE_NAME ? caches.delete(k) : null)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET" || event.request.headers.has("Authorization")) return;
  const url = new URL(event.request.url);
  const scope = new URL(self.registration.scope);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  // Only cache known public app assets, including the dynamically loaded study modules.
  const relative = url.pathname.slice(scope.pathname.length);
  const shell = relative === "" || relative === "index.html" ? "index.html" : relative === "share-target.html" ? "share-target.html" : null;
  const publicAsset = CORE_ASSETS.some(asset => {
    const known = new URL(asset, scope);
    return known.pathname === url.pathname && known.search === url.search;
  }) || /^tangocho2-[a-z0-9-]+\.js$/.test(relative) && /^\?v=[a-zA-Z0-9.-]+$/.test(url.search);
  const cacheable = response => response.ok && !response.redirected &&
    !/\b(?:private|no-store)\b/i.test(response.headers.get("Cache-Control") || "") &&
    !response.headers.has("Authorization") && !response.headers.has("Set-Cookie");
  const accept = event.request.headers.get("accept") || "";
  const isNav = event.request.mode === "navigate" || accept.includes("text/html");
  const isAppCode = url.origin === self.location.origin && /\.(?:js|css|json|svg)$/.test(url.pathname);
  if (!publicAsset && !(isNav && shell)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);

    if (isNav && shell) {
      const canonical = new URL(shell, scope).href;
      // Shared text stays in the navigation URL; never cache or send its query to the server.
      if (shell === "share-target.html") {
        const cached = await cache.match(canonical);
        if (cached) return cached;
      }
      try {
        const fresh = await fetch(canonical, { cache: "no-store", credentials: "omit", referrerPolicy: "no-referrer" });
        if (fresh && cacheable(fresh)) await cache.put(canonical, fresh.clone()).catch(() => {});
        if (fresh && fresh.ok) return fresh;
      } catch (_) {}
      return (await cache.match(canonical)) || (shell === "index.html" && await cache.match(scope.href)) || Response.error();
    }

    if (isAppCode) {
      try {
        const fresh = await fetch(event.request, { cache: "no-store" });
        if (fresh && cacheable(fresh)) await cache.put(event.request, fresh.clone()).catch(() => {});
        return fresh;
      } catch (_) {
        return (await cache.match(event.request)) || Response.error();
      }
    }

    const cached = await cache.match(event.request);
    if (cached) return cached;

    try {
      const fresh = await fetch(event.request);
      if (fresh && cacheable(fresh)) await cache.put(event.request, fresh.clone()).catch(() => {});
      return fresh;
    } catch (_) {
      return Response.error();
    }
  })());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// Web Push wakes this worker even when no application window is open.
self.addEventListener('push', event => {
  event.waitUntil(self.registration.showNotification('TANGO-CHO2', {
    body:'TOEIC練習の時間です。読解・Part 5・語彙を少しずつ。',
    icon:new URL('./icons/icon-192-v27.png',self.registration.scope).href,
    badge:new URL('./icons/icon-192-v27.png',self.registration.scope).href,
    tag:'tc2-commute',
    data:{url:new URL('./#commute',self.registration.scope).href}
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const target=new URL('./#commute',self.registration.scope).href;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of windows){
      if(client.url.startsWith(self.registration.scope)){
        await client.navigate(target);await client.focus();return;
      }
    }
    await self.clients.openWindow(target);
  })());
});