/// <reference lib="webworker" />
// vite.config.ts replaces both placeholders after the build: the cache name
// with a hash of the built files, and the list with every file to precache.
const sw = self as unknown as ServiceWorkerGlobalScope;

const CACHE_NAME = "cache_name_placeholder";
const FILES_TO_CACHE = ["assets_to_cache_placeholder"];

sw.addEventListener("install", (event) => {
  void sw.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(FILES_TO_CACHE)));
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)))),
  );
});

sw.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Leave cross-origin requests (auth, sync) and writes to the network.
  if (event.request.method !== "GET" || url.origin !== sw.location.origin) {
    return;
  }
  // Button-sound audio is not precached: the build emits every sound, but
  // the app plays one. Keep the one it loads so clicks work offline.
  if (url.pathname.endsWith(".mp3")) {
    event.respondWith(cacheOnFetch(event.request));
    return;
  }
  // Every route is the same single page, so tenant and task routes work offline.
  const key = event.request.mode === "navigate" ? "/index.html" : `${url.origin}${url.pathname}`;
  event.respondWith(
    caches.match(key).then((response) => response ?? fetch(event.request)),
  );
});

/** Serve from the cache, or fetch and keep a copy for offline use. */
async function cacheOnFetch(request: Request): Promise<Response> {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  if (response.ok) {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  }
  return response;
}
