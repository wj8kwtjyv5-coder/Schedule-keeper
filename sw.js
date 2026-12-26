const CACHE = "sk-v8";
const ASSETS = ["/", "/index.html", "/manifest.json", "/planner.js", "/vendor/preact.module.js", "/vendor/hooks.module.js", "/vendor/htm.module.js", "/vendor/htm-preact.module.js"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(keys =>
    Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
  ));
  self.clients.claim();
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (url.pathname.startsWith("/api/") || e.request.method !== "GET") return;
  // Network-first for the app page so updates arrive without a cache bump; cached copy when offline
  if (e.request.mode === "navigate") {
    e.respondWith(
      fetch(e.request).then(res => {
        if (res.ok) { const clone = res.clone(); caches.open(CACHE).then(c => c.put("/index.html", clone)); }
        return res;
      }).catch(() => caches.match("/index.html").then(r => r || caches.match("/")))
    );
    return;
  }
  // The planner changes with the app page, so it has to be just as fresh
  if (url.pathname === "/planner.js") {
    e.respondWith(
      fetch(e.request).then(res => {
        if (res.ok) { const clone = res.clone(); caches.open(CACHE).then(c => c.put("/planner.js", clone)); }
        return res;
      }).catch(() => caches.match("/planner.js"))
    );
    return;
  }
  e.respondWith(
    caches.match(e.request).then(cached =>
      cached || fetch(e.request).then(res => {
        if (res.ok && e.request.method === "GET") {
          const clone = res.clone();
          caches.open(CACHE).then(c => c.put(e.request, clone));
        }
        return res;
      })
    )
  );
});

// Push notification relay — app posts { type:"SHOW_NOTIFICATION", title, body, tag }
self.addEventListener("message", e => {
  if (e.data?.type === "SHOW_NOTIFICATION") {
    e.waitUntil(
      self.registration.showNotification(e.data.title, {
        body:   e.data.body  || "",
        icon:   "/icon-192.png",
        badge:  "/icon-192.png",
        tag:    e.data.tag   || "sk-notif",
        silent: false,
        data:   e.data.data  || {},
      })
    );
  }
});
