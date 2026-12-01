const CACHE = "litloot-epubs-v3";
const MAX_BOOKS = 8;

self.addEventListener("install", (event) => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

function isEpub(url) {
  return url.includes("/api/epub") || url.endsWith(".epub");
}

async function trim(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MAX_BOOKS;
  if (extra <= 0) return;
  // Cache API order is insertion order; oldest first
  await Promise.all(keys.slice(0, extra).map((k) => cache.delete(k)));
}

self.addEventListener("fetch", (event) => {
  const url = event.request.url;
  if (!isEpub(url)) return;
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(event.request);
      if (cached) return cached;
      try {
        const res = await fetch(event.request);
        if (res.ok && (res.headers.get("content-type") || "").includes("epub")) {
          await cache.put(event.request, res.clone());
          await trim(cache);
        }
        return res;
      } catch {
        return cached || new Response("Offline", { status: 503 });
      }
    })
  );
});
