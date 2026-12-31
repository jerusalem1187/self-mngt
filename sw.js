// Service worker: cache-first for the app shell, and nothing else.
// - Requests to any other origin (the GitHub API) are not touched at all, so API responses
//   are never cached here.
// - Same-origin files that are not in SHELL go to the network and are not stored.
// - VERSION is stamped by tools/build_app.py with a hash of the shell files; a new version
//   installs a new cache and deletes the old ones.
const VERSION = "lifesci-0.6.0-e5086a043b";
const SHELL = [
  "./",
  "index.html",
  "theme.css",
  "app.css",
  "mobile.css",
  "todos.js",
  "todo-ui.js",
  "money.js",
  "money-ui.js",
  "rules.js",
  "ics.js",
  "dialog.js",
  "app.js",
  "views.js",
  "pages.js",
  "home.js",
  "parts.js",
  "toast.js",
  "core.js",
  "store2.js",
  "sync.js",
  "uistate.js",
  "dom.js",
  "motto.js",
  "manifest.webmanifest",
  "offline.html",
  "state.json",
  "demo-v2.json",
  "demo-rules.json",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(VERSION).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("lifesci-") && k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;   // API calls pass straight through
  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(req, { ignoreSearch: req.mode === "navigate" });
    if (hit) return hit;
    try {
      return await fetch(req);                                               // not in the shell: network only, not stored
    } catch (e) {
      if (req.mode === "navigate") return (await cache.match("offline.html")) || Response.error();
      return Response.error();
    }
  })());
});
