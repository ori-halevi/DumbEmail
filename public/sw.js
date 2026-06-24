// DumbEmail service worker. Conservative for an email app: the API is never
// cached (mail/auth must always be fresh), only immutable static assets and
// page *shells* are. The shells matter for offline: our chat/topic pages are
// client-rendered (the actual mail is fetched in the browser and falls back to
// the localStorage snapshot), so a cached shell carries no stale mail — it just
// lets the app boot offline and render from saved data instead of a dead wall.
const CACHE = "dumbemail-v4"; // offline shell + immutable static assets
const PAGE_CACHE = "dumbemail-pages-v4"; // navigated page shells (LRU-capped)
const PAGE_MAX = 60; // cap so browsing many threads can't bloat storage
const SHELL = ["/offline.html", "/icon.svg?v=2", "/icons/icon-192.png?v=2"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  const keep = [CACHE, PAGE_CACHE];
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !keep.includes(k)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Keep a cache to at most `max` most-recent entries (keys() is insertion order).
async function trim(name, max) {
  const cache = await caches.open(name);
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never cache the API — mail/auth must always be fresh.
  if (url.pathname.startsWith("/api/")) return;

  // Page loads: network-first (always try fresh), but cache a copy of the
  // mail-free shell so that offline we can serve the real page — which then
  // boots and renders from the localStorage snapshot — instead of a dead
  // "no internet" wall. Only if we have nothing cached do we show offline.html.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches
            .open(PAGE_CACHE)
            .then((c) => c.put(req, copy))
            .then(() => trim(PAGE_CACHE, PAGE_MAX))
            .catch(() => {});
          return res;
        })
        .catch(() =>
          caches
            .match(req, { ignoreVary: true, ignoreSearch: true })
            .then((hit) => hit || caches.match("/offline.html")),
        ),
    );
    return;
  }

  // Immutable static assets (hashed Next chunks, icons): cache-first.
  if (
    url.pathname.startsWith("/_next/static/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/icon.svg"
  ) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy));
            return res;
          }),
      ),
    );
  }
});
