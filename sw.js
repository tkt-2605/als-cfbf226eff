// Network-first: always show live data when the PC is reachable; fall back to the
// last copy when it is not, so the app still opens and shows the last orders.
const CACHE = "alscreen-v1";
const SHELL = ["./", "static/style.css", "static/app.js", "static/vendor/lightweight-charts.js",
               "static/manifest.webmanifest", "static/icons/icon-192.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request)
      .then((r) => { const copy = r.clone(); if (r.ok) caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request))
  );
});
