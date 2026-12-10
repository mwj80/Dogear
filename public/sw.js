// LitLoot service worker: keeps book files so a signed-in reader can keep reading with no connection.
//
// P262 (replaces the P239-era cache-first worker):
// - A book file is stored under the OWNER that was signed in when it was downloaded: "k:<kid id>" for a kid,
//   "p:<hash>" for a parent (the hash comes from /api/session; it is not the Clerk id). The stored key is
//   /__lit/<owner>/<book url>, so one person's copy is never found for another.
// - Online, every book request first asks the server who is signed in (/api/session, no-store, tiny). The server
//   is the only source of truth: a copy is served only for the owner it was stored for and only if that owner is
//   still signed in. Anything stored for someone else (or for nobody) is deleted at that moment, and open pages
//   are told to drop the matching ll-pos / ll-spl entries.
// - The book request itself always goes to the network with cache "no-store" (the browser's own HTTP cache is not
//   allowed to answer for the server either).
// - Offline (the session check cannot be reached: no network, timeout, or a 5xx), a stored copy is served only if
//   the owner has a marker whose "until" time has not passed. The server sets "until": for a kid it is the exact
//   end of the kid session cookie (30 days after sign-in); for a parent it is a short grace after the last online
//   check. A stored copy with no valid marker is deleted.
// - The owner of a request is taken from the page that asked (/kid/<id>/... or /parent/...). A page we cannot
//   place gets no cache at all.
const CACHE = "litloot-epubs-v4"; // book copies, keyed per owner
const SESS = "litloot-epubs-session-v4"; // one small marker per owner: until when offline reading is allowed
const PUBLIC = "litloot-public-books-v4"; // the free books LitLoot ships as static files (nothing private)
const MAX_BOOKS = 8; // per owner
const BOOK_PREFIX = "/__lit/";
const MARK_PREFIX = "/__lit-session/";
const CHECK_TIMEOUT_MS = 5000;

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // Deleting every other cache also removes the v3 copies, which were stored with no owner.
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== SESS && k !== PUBLIC).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const origin = () => self.location.origin;
const bookKey = (owner, url) => new Request(origin() + BOOK_PREFIX + owner + "/" + encodeURIComponent(url));
const markKey = (owner) => new Request(origin() + MARK_PREFIX + owner);
const ownerOfKey = (req, prefix) => {
  const p = new URL(req.url).pathname;
  return p.startsWith(prefix) ? decodeURIComponent(p.slice(prefix.length).split("/")[0]) : null;
};

async function setMarker(owner, until) {
  if (!owner || !Number.isFinite(until)) return;
  const c = await caches.open(SESS);
  await c.put(markKey(owner), new Response(JSON.stringify({ until }), { headers: { "content-type": "application/json" } }));
}

async function markerValid(owner) {
  const c = await caches.open(SESS);
  const r = await c.match(markKey(owner));
  if (!r) return false;
  try {
    const j = await r.json();
    return typeof j.until === "number" && Date.now() < j.until;
  } catch {
    return false;
  }
}

async function ownersPresent() {
  const out = new Set();
  const books = await caches.open(CACHE);
  for (const k of await books.keys()) {
    const o = ownerOfKey(k, BOOK_PREFIX);
    if (o) out.add(o);
  }
  const marks = await caches.open(SESS);
  for (const k of await marks.keys()) {
    const o = ownerOfKey(k, MARK_PREFIX);
    if (o) out.add(o);
  }
  return out;
}

async function dropOwner(owner) {
  const books = await caches.open(CACHE);
  for (const k of await books.keys()) {
    if (ownerOfKey(k, BOOK_PREFIX) === owner) await books.delete(k);
  }
  const marks = await caches.open(SESS);
  await marks.delete(markKey(owner));
}

async function tellPages(msg) {
  try {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) c.postMessage(msg);
  } catch {
    // no page to tell
  }
}

/** Keep only what belongs to the people the server says are signed in; delete the rest. */
async function reconcile(sess) {
  const keep = new Set();
  if (sess.kid) keep.add("k:" + sess.kid);
  if (sess.parent) keep.add("p:" + sess.parent);
  for (const owner of await ownersPresent()) if (!keep.has(owner)) await dropOwner(owner);
  await tellPages({ type: "litloot-keep", kid: sess.kid || null, parent: !!sess.parent });
}

async function checkSession() {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), CHECK_TIMEOUT_MS);
  try {
    const r = await fetch("/api/session", { cache: "no-store", credentials: "same-origin", signal: ctl.signal });
    if (!r.ok) return null; // the server could not say (5xx): treated like offline, never like "signed out"
    const j = await r.json();
    if (!j || typeof j !== "object" || !("kid" in j) || !("parent" in j)) return null;
    return j;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function pageOwner(event) {
  let url = "";
  try {
    if (event.clientId) {
      const c = await self.clients.get(event.clientId);
      if (c) url = c.url;
    }
  } catch {
    // fall through to the referrer
  }
  if (!url) url = event.request.referrer || "";
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const m = /^\/kid\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/|$)/i.exec(path);
  if (m) return { kind: "kid", id: m[1].toLowerCase() };
  if (/^\/parent(\/|$)/.test(path)) return { kind: "parent" };
  return null;
}

async function trim(owner) {
  const books = await caches.open(CACHE);
  const mine = (await books.keys()).filter((k) => ownerOfKey(k, BOOK_PREFIX) === owner);
  const extra = mine.length - MAX_BOOKS;
  if (extra > 0) await Promise.all(mine.slice(0, extra).map((k) => books.delete(k))); // oldest first
}

const fromNetwork = (req) => fetch(req.url, { cache: "no-store", credentials: "same-origin" });

async function handleBook(event) {
  const req = event.request;
  const ctx = await pageOwner(event);
  if (!ctx) return fromNetwork(req); // cannot tell whose page this is: no stored copy is used or made

  const sess = await checkSession();
  if (sess) {
    await reconcile(sess);
    let owner = null;
    let until = 0;
    if (ctx.kind === "kid" && sess.kid && sess.kid === ctx.id) {
      owner = "k:" + sess.kid;
      until = sess.kidUntil;
    } else if (sess.parent) {
      owner = "p:" + sess.parent;
      until = sess.parentUntil;
    }
    if (!owner) return fromNetwork(req); // nobody who may own this page's books is signed in: the server answers
    const books = await caches.open(CACHE);
    const hit = await books.match(bookKey(owner, req.url));
    if (hit) {
      await setMarker(owner, until);
      return hit;
    }
    const res = await fromNetwork(req);
    if (res.ok && (res.headers.get("content-type") || "").includes("epub")) {
      await books.put(bookKey(owner, req.url), res.clone());
      await setMarker(owner, until);
      await trim(owner);
    } else if (res.status === 401) {
      await dropOwner(owner);
    } else if (res.status === 403 || res.status === 404) {
      await books.delete(bookKey(owner, req.url));
    }
    return res;
  }

  // The server could not be asked. Serve a stored copy only for this page's own owner, only before "until".
  let owner = null;
  if (ctx.kind === "kid") owner = "k:" + ctx.id;
  else for (const o of await ownersPresent()) if (o.startsWith("p:")) owner = o;
  if (owner) {
    if (await markerValid(owner)) {
      const books = await caches.open(CACHE);
      const hit = await books.match(bookKey(owner, req.url));
      if (hit) return hit;
    } else {
      await dropOwner(owner); // the sign-in this copy was stored under has ended
      await tellPages({ type: "litloot-drop", owner });
    }
  }
  try {
    return await fromNetwork(req);
  } catch {
    return new Response("Offline", { status: 503 });
  }
}

// The free books shipped with the site are public files, kept as before.
async function handlePublic(req) {
  const cache = await caches.open(PUBLIC);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res.ok && (res.headers.get("content-type") || "").includes("epub")) {
      await cache.put(req, res.clone());
      const keys = await cache.keys();
      if (keys.length > MAX_BOOKS) await Promise.all(keys.slice(0, keys.length - MAX_BOOKS).map((k) => cache.delete(k)));
    }
    return res;
  } catch {
    return new Response("Offline", { status: 503 });
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== origin()) return;
  if (url.pathname === "/api/epub") event.respondWith(handleBook(event));
  else if (url.pathname.endsWith(".epub")) event.respondWith(handlePublic(req));
});
