// The build (astro.config.mjs) replaces both placeholders: the cache name
// with a hash of the built files, and the list with every file to precache.
const CACHE_NAME = "cache_name_placeholder";
const FILES_TO_CACHE = ["assets_to_cache_placeholder"];

self.addEventListener("install", (event) => {
  void self.skipWaiting();
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(FILES_TO_CACHE)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((names) =>
      Promise.all(names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name)))),
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin) {
    return;
  }
  // Button-sound audio is not precached: the build emits every sound, but
  // the site plays one. Keep the one it loads so clicks work offline.
  if (url.pathname.endsWith(".mp3")) {
    event.respondWith(cacheOnFetch(event.request));
    return;
  }
  // Pages come from the network so a deploy shows up at once; the cached
  // copy is for offline. Everything else has a hashed name or rarely changes.
  if (!/\.[a-z0-9]+$/i.test(url.pathname)) {
    event.respondWith(fetch(event.request).catch(() => cachedPage(url.pathname)));
    return;
  }
  event.respondWith(
    caches.match(url.pathname).then((response) => response ?? fetch(event.request)),
  );
});

/** The precached copy of a page: /about/ and /about are /about/index.html. */
async function cachedPage(pathname) {
  const key = pathname.endsWith("/") ? `${pathname}index.html` : `${pathname}/index.html`;
  return (await caches.match(key)) ?? Response.error();
}

/** Serve from the cache, or fetch and keep a copy for offline use. */
async function cacheOnFetch(request) {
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
