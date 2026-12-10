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
//
// P263 (cold-start offline reading, kids only):
// - The app shell for offline use is the static page /kid/offline (no personal data; fetched with no cookies). A kid's
//   copy of it, the list of that kid's offline books (title, author, book address, last counted spot) and the queue of
//   reading saves made while offline are stored per owner in DATA under /__lit-data/k:<kid id>/..., with the same
//   rules as the book copies: written only after /api/session confirms that kid is signed in, served offline only
//   before that kid's "until", deleted when someone else is signed in, when the time has passed, and at sign-out.
// - Offline, opening "/", /kid/sign-in, /kid/<id> or /kid/<id>/book/<slug> gets that shell (or, for "/" and the
//   sign-in page, a redirect to the one kid with a valid sign-in on this device). Every other kid page (the shop,
//   rewards, delete) gets a fixed "You're offline" page, so nothing about money is ever shown or acted on from a copy.
//   Online, these navigations go to the network exactly as before; the stored shell is used only if the network fails.
// - The site's own script and style files the shell needs, and the two pinned reader libraries (JSZip, epub.js,
//   still checked against their SRI hashes by the page), are kept in APP (public files, nothing personal).
// - A reading save (the reader's server action or its /api/progress beacon) that cannot reach the server is kept in
//   the kid's queue: one entry per book holding the highest counted spot and the latest place. When that kid is seen
//   signed in online again, each entry is sent once to /api/progress, the same route the reader's beacon uses. The
//   server's credit rules are unchanged: a save can never count more than the server allows, and sending the same
//   entry again counts nothing more.
const CACHE = "litloot-epubs-v4"; // book copies, keyed per owner
const SESS = "litloot-epubs-session-v4"; // one small marker per owner: until when offline reading is allowed
const PUBLIC = "litloot-public-books-v4"; // the free books LitLoot ships as static files (nothing private)
const DATA = "litloot-epubs-offline-v1"; // P263: per-kid shell copy, offline book list and save queue
const APP = "litloot-app-v1"; // P263: the shell's script/style files and the two reader libraries (public)
const DATA_PREFIX = "/__lit-data/";
const SHELL_PATH = "/kid/offline";
const LIBS = [
  "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
  "https://cdn.jsdelivr.net/npm/epubjs@0.3.93/dist/epub.min.js"
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
      .then((keys) => Promise.all(keys.filter((k) => ![CACHE, SESS, PUBLIC, DATA, APP].includes(k)).map((k) => caches.delete(k))))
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
  // P263: "seen" (when the server last confirmed this owner) picks the kid for an offline cold start.
  await c.put(markKey(owner), new Response(JSON.stringify({ until, seen: Date.now() }), { headers: { "content-type": "application/json" } }));
}

async function readMarker(owner) {
  const c = await caches.open(SESS);
  const r = await c.match(markKey(owner));
  if (!r) return null;
  try {
    const j = await r.json();
    return typeof j.until === "number" ? j : null;
  } catch {
    return null;
  }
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
  const data = await caches.open(DATA);
  for (const k of await data.keys()) {
    const o = ownerOfKey(k, DATA_PREFIX);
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
  const data = await caches.open(DATA);
  for (const k of await data.keys()) {
    if (ownerOfKey(k, DATA_PREFIX) === owner) await data.delete(k);
  }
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

// ---------------------------------------------------------------------------------------------------------------
// P263: cold-start offline reading for a kid (see the header).

const dataKey = (owner, part) => new Request(origin() + DATA_PREFIX + owner + "/" + part);
const partOfKey = (req) => {
  const p = new URL(req.url).pathname.slice(DATA_PREFIX.length);
  const i = p.indexOf("/");
  return i < 0 ? "" : p.slice(i + 1);
};
const jsonResponse = (obj) =>
  new Response(JSON.stringify(obj), { headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function readJson(cache, key) {
  const r = await cache.match(key);
  if (!r) return null;
  try {
    return await r.json();
  } catch {
    return null;
  }
}

/** Anything kept for an owner whose offline time has passed (or who has no marker) is deleted. */
async function sweepExpired() {
  for (const o of await ownersPresent()) {
    const m = await readMarker(o);
    if (!m || Date.now() >= m.until) {
      await dropOwner(o);
      await tellPages({ type: "litloot-drop", owner: o });
    }
  }
}

async function hasShell(owner) {
  const data = await caches.open(DATA);
  return !!(await data.match(dataKey(owner, "shell")));
}

/** The kid an offline cold start opens: the one with a valid sign-in on this device the server confirmed last. */
async function offlineKid() {
  await sweepExpired();
  let best = null;
  for (const o of await ownersPresent()) {
    if (!o.startsWith("k:")) continue;
    const m = await readMarker(o);
    if (!m || Date.now() >= m.until || !(await hasShell(o))) continue;
    if (!best || (m.seen || 0) > best.seen) best = { id: o.slice(2), seen: m.seen || 0 };
  }
  return best ? best.id : null;
}

const SHELL_REFRESH_MS = 60 * 60 * 1000;

/** Stores this kid's copy of the static shell page and the public files it needs. */
async function storeShell(owner) {
  const data = await caches.open(DATA);
  const old = await data.match(dataKey(owner, "shell"));
  if (old && Date.now() - Number(old.headers.get("x-litloot-stored") || 0) < SHELL_REFRESH_MS) return;
  let res;
  try {
    // No cookies: the shell is the same static page for everyone and carries nothing about the kid.
    res = await fetch(SHELL_PATH, { credentials: "omit", cache: "no-store", redirect: "error" });
  } catch {
    return;
  }
  if (!res.ok || !(res.headers.get("content-type") || "").includes("text/html")) return;
  const html = await res.text();
  const assets = new Set();
  for (const m of html.matchAll(/(?:src|href)="(\/_next\/static\/[^"\\]+)"/g)) assets.add(m[1].replace(/&amp;/g, "&"));
  for (const m of html.matchAll(/static\/(?:chunks|css|media)\/[A-Za-z0-9_\-/.%~]+?\.(?:js|css|woff2)/g)) assets.add("/_next/" + m[0]);
  const app = await caches.open(APP);
  for (const a of assets) {
    if (await app.match(origin() + a)) continue;
    try {
      const r = await fetch(a, { credentials: "omit" });
      if (r.ok) await app.put(origin() + a, r);
    } catch {
      return; // went offline part-way: keep the previous shell
    }
  }
  for (const lib of LIBS) {
    if (await app.match(lib)) continue;
    try {
      const r = await fetch(lib, { mode: "cors", credentials: "omit" });
      if (r.ok) await app.put(lib, r);
    } catch {
      return;
    }
  }
  const keep = new Set([...[...assets].map((a) => origin() + a), ...LIBS]);
  for (const k of await app.keys()) if (!keep.has(k.url)) await app.delete(k); // files of older builds
  const headers = { "content-type": "text/html; charset=utf-8", "x-litloot-stored": String(Date.now()) };
  const csp = res.headers.get("content-security-policy");
  if (csp) headers["content-security-policy"] = csp;
  for (const o of await ownersPresent()) {
    if (o.startsWith("k:")) await data.put(dataKey(o, "shell"), new Response(html, { headers }));
  }
}

const str = (v, max) => (typeof v === "string" && v.length <= max ? v : null);
const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** An online kid book page lists its book for offline use. Stored only if the server says this kid is signed in. */
async function registerBook(d) {
  const b = d && d.book;
  if (!b || !UUID_RE.test(String(d.kid || "")) || !UUID_RE.test(String(b.bookId || ""))) return;
  const slug = str(b.slug, 200);
  const epubPath = str(b.epubPath, 1000);
  if (!slug || !/^[A-Za-z0-9._-]+$/.test(slug) || !epubPath || !epubPath.startsWith("/") || epubPath.startsWith("//")) return;
  // P264 (retest 211): one slow or failed answer from /api/session (a cold server right after sign-in) must not
  // leave the book unlisted, so ask once more before giving up.
  let sess = await checkSession();
  if (!sess) {
    await new Promise((r) => setTimeout(r, 2500));
    sess = await checkSession();
  }
  if (!sess) return;
  await reconcile(sess);
  if (!sess.kid || sess.kid !== String(d.kid).toLowerCase()) return;
  const owner = "k:" + sess.kid;
  await setMarker(owner, sess.kidUntil);
  const entry = {
    bookId: String(b.bookId).toLowerCase(),
    slug,
    title: str(b.title, 500) || "",
    author: str(b.author, 500) || "",
    epubPath,
    startLocation: num(b.startLocation),
    startCfi: str(b.startCfi, 2000),
    initialTotal: num(b.initialTotal),
    readThis: num(b.readThis),
    readAcross: num(b.readAcross),
    today: str(b.today, 20) || "",
    at: Date.now()
  };
  const data = await caches.open(DATA);
  await data.put(dataKey(owner, "book/" + entry.bookId), jsonResponse(entry));
  const mine = (await data.keys()).filter((k) => ownerOfKey(k, DATA_PREFIX) === owner && partOfKey(k).startsWith("book/"));
  if (mine.length > MAX_BOOKS * 2) await Promise.all(mine.slice(0, mine.length - MAX_BOOKS * 2).map((k) => data.delete(k)));
  await storeShell(owner);
  await syncQueue(sess);
  await refreshGrant(owner, sess.kid, entry.bookId);
  await ensureEpub(owner, sess, epubPath);
}

/**
 * P264 (retest 211): a book is listed for offline reading only when its file is stored. The reader's own download
 * stores it, but if that download went past before the worker was in charge of the page (a first visit) or before the
 * sign-in could be confirmed, nothing was stored and the shelf stayed empty. So, a few seconds after the book is
 * registered, the worker fetches the file itself if it is still missing (same rules and same place as the reader's).
 */
async function ensureEpub(owner, sess, epubPath) {
  await new Promise((r) => setTimeout(r, 6000));
  try {
    if (await epubStored(owner, epubPath)) return;
    const url = origin() + epubPath;
    if (new URL(url).pathname === "/api/epub") {
      const res = await fromNetwork(new Request(url));
      if (res.ok && (res.headers.get("content-type") || "").includes("epub")) {
        const books = await caches.open(CACHE);
        await books.put(bookKey(owner, url), res.clone());
        await setMarker(owner, sess.kidUntil);
        await trim(owner);
      }
    } else if (epubPath.endsWith(".epub")) {
      await handlePublic(new Request(url));
    }
  } catch {
    // offline or refused: the reader's own download (or the next visit) stores it
  }
}

// ---- P264: offline reading credit ---------------------------------------------------------------------------------
// While the kid is signed in and online, the server gives this device a signed, single-use grant for each book they
// open (POST /api/offline-grant). A save made offline is queued with that book's grant and sent once when the device
// is back online; the server alone decides what it is worth (server time since the grant, 90 per grant, 90 per kid
// per New York day). The device's clock and the queued numbers can't add anything. If the family turned offline
// credit off, the server says so and no grant is kept: offline reading then works exactly as in P263.

/** Asks the server for this book's grant and keeps it (or forgets all grants if offline credit is off). */
async function refreshGrant(owner, kid, bookId) {
  // A save waiting to be sent holds this book's grant: refreshing would make it stop working, so wait for the send.
  const held = await readJson(await caches.open(DATA), dataKey(owner, "queue/" + bookId));
  if (held && held.grant) return;
  let r;
  try {
    r = await fetch("/api/offline-grant", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ childId: kid, bookId })
    });
  } catch {
    return; // offline: keep what we have
  }
  if (!r.ok) return;
  let j = null;
  try {
    j = await r.json();
  } catch {
    return;
  }
  const data = await caches.open(DATA);
  if (j && j.offlineCredit === false) {
    for (const k of await data.keys()) {
      if (ownerOfKey(k, DATA_PREFIX) === owner && partOfKey(k).startsWith("grant/")) await data.delete(k);
    }
    await data.put(dataKey(owner, "settings"), jsonResponse({ offlineCredit: false }));
    return;
  }
  if (!j || typeof j.grant !== "string" || !/^[0-9a-f-]{36}\.[0-9a-f]{64}$/.test(j.grant)) return;
  await data.put(dataKey(owner, "grant/" + bookId), jsonResponse({ grant: j.grant, expiresAt: num(j.expiresAt) }));
  await data.put(dataKey(owner, "settings"), jsonResponse({ offlineCredit: true }));
}

// While the kid reads online, the book's grant is refreshed now and then (at most every 2 minutes per book), so an
// offline window starts close to when the connection was lost, not when the book was first opened.
const lastRefresh = new Map();
const REFRESH_MS = 2 * 60 * 1000;
async function refreshAfterSave(event, kind, text) {
  const ctx = await pageOwner(event);
  if (!ctx || ctx.kind !== "kid") return;
  let p = JSON.parse(text);
  if (kind === "action") p = Array.isArray(p) && p.length === 1 ? p[0] : null;
  if (!p || typeof p !== "object" || String(p.childId).toLowerCase() !== ctx.id || !UUID_RE.test(String(p.bookId || ""))) return;
  const owner = "k:" + ctx.id;
  if (!(await markerValid(owner)) || !(await creditOn(owner))) return;
  const bookId = String(p.bookId).toLowerCase();
  const key = owner + "/" + bookId;
  if (Date.now() - (lastRefresh.get(key) || 0) < REFRESH_MS) return;
  lastRefresh.set(key, Date.now());
  await refreshGrant(owner, ctx.id, bookId);
}

/** Is offline credit on for this kid (as the server last said)? */
async function creditOn(owner) {
  const s = await readJson(await caches.open(DATA), dataKey(owner, "settings"));
  return !!(s && s.offlineCredit === true);
}

/** Any page of the signed-in kid asks which offline wording to show. */
async function handleStatus(event) {
  const ctx = await pageOwner(event);
  if (!ctx || ctx.kind !== "kid") return jsonResponse({ offlineCredit: false });
  const owner = "k:" + ctx.id;
  if (!(await markerValid(owner))) return jsonResponse({ offlineCredit: false });
  return jsonResponse({ offlineCredit: await creditOn(owner) });
}

async function epubStored(owner, epubPath) {
  const url = origin() + epubPath;
  if (new URL(url).pathname === "/api/epub") return !!(await (await caches.open(CACHE)).match(bookKey(owner, url)));
  if (epubPath.endsWith(".epub")) return !!(await (await caches.open(PUBLIC)).match(url));
  return false;
}

/** The shell asks for its kid's offline books. Only the page's own kid, only while that kid is signed in. */
async function handleShelf(event) {
  const none = (online) => jsonResponse({ kid: null, books: [], online });
  const ctx = await pageOwner(event);
  if (!ctx || ctx.kind !== "kid") return none(false);
  const owner = "k:" + ctx.id;
  const sess = await checkSession();
  if (sess) {
    await reconcile(sess);
    if (sess.kid !== ctx.id) return none(true);
    await setMarker(owner, sess.kidUntil);
    await syncQueue(sess);
  } else {
    await sweepExpired();
    if (!(await markerValid(owner))) return none(false);
  }
  const data = await caches.open(DATA);
  const books = [];
  for (const k of await data.keys()) {
    if (ownerOfKey(k, DATA_PREFIX) !== owner || !partOfKey(k).startsWith("book/")) continue;
    const e = await readJson(data, k);
    if (!e || !(await epubStored(owner, e.epubPath))) continue;
    const q = await readJson(data, dataKey(owner, "queue/" + e.bookId));
    if (q) {
      e.startLocation = Math.max(e.startLocation, num(q.maxLocation));
      if (q.currentCfi) e.startCfi = q.currentCfi;
    }
    books.push(e);
  }
  books.sort((a, b) => b.at - a.at);
  return jsonResponse({ kid: ctx.id, books, online: !!sess, offlineCredit: await creditOn(owner) });
}

// ---- reading saves made while offline --------------------------------------------------------------------------

const SAVE_KEYS = new Set(["childId", "bookId", "maxLocation", "totalLocations", "currentCfi"]);

/** Keeps a reading save that could not reach the server. Anything that is not exactly a reader save is ignored. */
async function queueSave(event, kind, text) {
  const ctx = await pageOwner(event);
  if (!ctx || ctx.kind !== "kid") return;
  let p = JSON.parse(text);
  if (kind === "action") p = Array.isArray(p) && p.length === 1 ? p[0] : null;
  if (!p || typeof p !== "object" || Array.isArray(p)) return;
  for (const k of Object.keys(p)) if (!SAVE_KEYS.has(k)) return;
  if (String(p.childId).toLowerCase() !== ctx.id || !UUID_RE.test(String(p.bookId || ""))) return;
  if (typeof p.maxLocation !== "number" || !Number.isFinite(p.maxLocation)) return;
  if (typeof p.totalLocations !== "number" || !Number.isFinite(p.totalLocations)) return;
  const owner = "k:" + ctx.id;
  if (!(await markerValid(owner))) return;
  const bookId = String(p.bookId).toLowerCase();
  const cfi = typeof p.currentCfi === "string" && p.currentCfi.startsWith("epubcfi(") && p.currentCfi.length <= 2000 ? p.currentCfi : null;
  const data = await caches.open(DATA);
  const key = dataKey(owner, "queue/" + bookId);
  const prev = await readJson(data, key);
  // P264: the queued save carries the book's grant from before it went offline (kept once attached).
  let grant = (prev && prev.grant) || null;
  if (!grant) {
    const g = await readJson(data, dataKey(owner, "grant/" + bookId));
    if (g && typeof g.grant === "string" && (await creditOn(owner))) grant = g.grant;
  }
  // One entry per book. The reader always sends its highest counted spot, so the highest one sent supersedes the rest.
  const entry = {
    childId: ctx.id,
    bookId,
    maxLocation: Math.max(num(prev && prev.maxLocation), num(p.maxLocation)),
    totalLocations: Math.max(num(prev && prev.totalLocations), num(p.totalLocations)),
    currentCfi: cfi || (prev && prev.currentCfi) || null,
    rev: ((prev && prev.rev) || 0) + 1
  };
  if (grant) entry.grant = grant;
  await data.put(key, jsonResponse(entry));
}

// P268: an offline save that carries a grant must reach the server BEFORE the reader's first online save after
// reconnecting. The server starts a grant's window no earlier than the kid's last online credit, so if the reader's
// save landed first it would use up the offline minutes. So when this kid has a queued save with a grant, that queue
// is sent first (at most GRANT_FIRST_MS of waiting; after that the live save goes on as before).
const GRANT_FIRST_MS = 8000;
async function grantsFirst(event) {
  const ctx = await pageOwner(event);
  if (!ctx || ctx.kind !== "kid") return;
  const owner = "k:" + ctx.id;
  const data = await caches.open(DATA);
  let held = false;
  for (const k of await data.keys()) {
    if (ownerOfKey(k, DATA_PREFIX) !== owner || !partOfKey(k).startsWith("queue/")) continue;
    const e = await readJson(data, k);
    if (e && e.grant) {
      held = true;
      break;
    }
  }
  if (!held) return;
  const sess = await checkSession();
  if (!sess || sess.kid !== ctx.id) return;
  await Promise.race([syncQueue(sess), new Promise((r) => setTimeout(r, GRANT_FIRST_MS))]);
}

async function handleSavePost(event, kind) {
  const copy = event.request.clone();
  try {
    await grantsFirst(event);
  } catch {
    // never stops the live save
  }
  try {
    const res = await fetch(event.request);
    if (res.ok) {
      // P264: keep this book's offline grant fresh while reading online (never delays the answer)
      event.waitUntil(
        copy
          .text()
          .then((t) => refreshAfterSave(event, kind, t))
          .catch(() => {})
      );
    }
    return res;
  } catch {
    try {
      await queueSave(event, kind, await copy.text());
    } catch {
      // not a save we understand: dropped, as before
    }
    return Response.error(); // the page sees the same network failure it sees today
  }
}

let syncing = null;
/** Sends the signed-in kid's queued saves once each to /api/progress (the reader's beacon route). */
function syncQueue(sess) {
  if (!sess || !sess.kid) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    const owner = "k:" + sess.kid;
    const data = await caches.open(DATA);
    for (const k of await data.keys()) {
      if (ownerOfKey(k, DATA_PREFIX) !== owner || !partOfKey(k).startsWith("queue/")) continue;
      const e = await readJson(data, k);
      if (!e) {
        await data.delete(k);
        continue;
      }
      const body = { childId: e.childId, bookId: e.bookId, maxLocation: e.maxLocation, totalLocations: e.totalLocations };
      if (e.currentCfi) body.currentCfi = e.currentCfi;
      if (typeof e.grant === "string") body.grant = e.grant;
      let r;
      try {
        r = await fetch("/api/progress", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body)
        });
      } catch {
        break; // offline again: keep everything for later
      }
      if (r.status === 429 || r.status >= 500) break; // try again later
      const now = await readJson(data, k);
      if (now && now.rev === e.rev) await data.delete(k); // a newer save arrived meanwhile: keep that one
      else if (now && e.grant && now.grant === e.grant) {
        // the grant was just spent: the newer save goes without it (it is then an ordinary save)
        delete now.grant;
        await data.put(k, jsonResponse(now));
      }
      if (e.grant) {
        const gk = dataKey(owner, "grant/" + e.bookId);
        const g = await readJson(data, gk);
        if (g && g.grant === e.grant) await data.delete(gk);
        await refreshGrant(owner, sess.kid, e.bookId);
      }
    }
  })().finally(() => {
    syncing = null;
  });
  return syncing;
}

async function syncNow() {
  const sess = await checkSession();
  if (!sess) {
    await sweepExpired();
    return;
  }
  await reconcile(sess);
  await syncQueue(sess);
}

self.addEventListener("message", (event) => {
  const d = event.data;
  if (!d || typeof d !== "object") return;
  if (d.type === "litloot-offline-book") event.waitUntil(registerBook(d));
  else if (d.type === "litloot-sync") event.waitUntil(syncNow());
});

// ---- navigations --------------------------------------------------------------------------------------------------

const OFFLINE_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline · LitLoot</title></head><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5"><h1>You’re offline</h1><p>This part of LitLoot needs an internet connection. Nothing here is shown or changed while you’re offline.</p><p>Books you opened on this device while signed in can still be read from <a href="/">Kid Home</a>.</p></body></html>`;
const offlinePage = () =>
  new Response(OFFLINE_HTML, { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

const KID_PAGE = /^\/kid\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/.*)?$/i;
const handlesNavigation = (path) => path === "/" || path === "/kid/sign-in" || KID_PAGE.test(path);

async function offlineNavigation(url) {
  await sweepExpired();
  const path = url.pathname;
  if (path === "/" || path === "/kid/sign-in") {
    const kid = await offlineKid();
    return kid ? Response.redirect(origin() + "/kid/" + kid, 302) : offlinePage();
  }
  const m = KID_PAGE.exec(path);
  if (!m) return offlinePage();
  const rest = m[2] || "";
  // Only Kid Home and the reader are offered offline; the shop, rewards and everything else get the fixed page.
  if (!(rest === "" || rest === "/" || /^\/book\/[A-Za-z0-9._-]+\/?$/.test(rest))) return offlinePage();
  const owner = "k:" + m[1].toLowerCase();
  if (!(await markerValid(owner))) return offlinePage();
  const shell = await (await caches.open(DATA)).match(dataKey(owner, "shell"));
  if (!shell) return offlinePage();
  const headers = new Headers(shell.headers);
  headers.set("cache-control", "no-store");
  headers.delete("x-litloot-stored");
  return new Response(await shell.blob(), { status: 200, headers });
}

async function handleNavigation(event) {
  try {
    return await fetch(event.request); // online: exactly what the server answers
  } catch {
    return offlineNavigation(new URL(event.request.url));
  }
}

async function fromApp(req) {
  const hit = await (await caches.open(APP)).match(req.url);
  if (hit) return hit;
  return fetch(req);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method === "POST") {
    if (url.origin !== origin()) return;
    if (url.pathname === "/api/progress") event.respondWith(handleSavePost(event, "beacon"));
    else if (req.headers.has("next-action") && /^\/kid\/[0-9a-f-]{36}\/book\//i.test(url.pathname)) event.respondWith(handleSavePost(event, "action"));
    return;
  }
  if (req.method !== "GET") return;
  if (LIBS.includes(req.url)) {
    event.respondWith(fromApp(req));
    return;
  }
  if (url.origin !== origin()) return;
  if (req.mode === "navigate") {
    if (handlesNavigation(url.pathname)) event.respondWith(handleNavigation(event));
    return;
  }
  if (url.pathname === "/api/epub") event.respondWith(handleBook(event));
  else if (url.pathname.endsWith(".epub")) event.respondWith(handlePublic(req));
  else if (url.pathname === "/__lit-offline/shelf") event.respondWith(handleShelf(event));
  else if (url.pathname === "/__lit-offline/status") event.respondWith(handleStatus(event));
  else if (url.pathname.startsWith("/_next/static/")) event.respondWith(fromApp(req));
});
