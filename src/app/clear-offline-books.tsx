"use client";

import { useEffect } from "react";

/**
 * P261/P262: what this browser keeps of the books read on it. The service worker (public/sw.js) stores book files
 * in Cache Storage under the signed-in owner (k:<kid id> or p:<label>), and the reader keeps each book's last spot
 * (ll-pos:<kid or "parent">:<book>) and page-size estimate (ll-spl:...) in localStorage.
 * All of it is removed at sign-out, and the parts that belong to someone no longer signed in are removed when the
 * service worker or a signed-out page notices. Font size and night mode (litloot-font / litloot-night) are display
 * settings and stay.
 * These cache names must match public/sw.js.
 */
const BOOK_CACHE = "litloot-epubs-v4";
const SESSION_CACHE = "litloot-epubs-session-v4";
const OFFLINE_CACHE = "litloot-epubs-offline-v1"; // P263: per-kid offline shell, book list and save queue

function ownerOf(url: string, prefix: string) {
  try {
    const p = new URL(url).pathname;
    return p.startsWith(prefix) ? decodeURIComponent(p.slice(prefix.length).split("/")[0]) : null;
  } catch {
    return null;
  }
}

/** Removes the stored copies of owners the test says to drop (and their offline markers). */
async function dropCachedOwners(drop: (owner: string) => boolean) {
  try {
    if (typeof caches === "undefined") return;
    for (const [name, prefix] of [[BOOK_CACHE, "/__lit/"], [SESSION_CACHE, "/__lit-session/"], [OFFLINE_CACHE, "/__lit-data/"]] as const) {
      if (!(await caches.has(name))) continue;
      const c = await caches.open(name);
      for (const k of await c.keys()) {
        const o = ownerOf(k.url, prefix);
        if (o && drop(o)) await c.delete(k);
      }
    }
  } catch {
    // Cache Storage can be unavailable (private mode); nothing stored then.
  }
}

/** Removes ll-pos / ll-spl entries whose owner part (a kid id, or "parent") the test says to drop. */
function dropLocalPositions(drop: (owner: string) => boolean) {
  try {
    const gone: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !(k.startsWith("ll-pos:") || k.startsWith("ll-spl:"))) continue;
      if (drop(k.split(":")[1] ?? "")) gone.push(k);
    }
    for (const k of gone) localStorage.removeItem(k);
  } catch {
    // localStorage blocked: nothing stored then.
  }
}

/** The service worker found out who is signed in: remove what belongs to anyone else. A parent may be reading a
 *  kid's page, so kids' entries stay while a parent is signed in. */
export function keepOnlySignedIn(m: { kid?: string | null; parent?: boolean }) {
  dropLocalPositions((o) => (o === "parent" ? !m.parent : !m.parent && o !== (m.kid ?? "")));
}

/** The service worker removed one owner's copies because that sign-in ended. */
export function dropOwnerPositions(owner: string) {
  if (owner.startsWith("p:")) dropLocalPositions((o) => o === "parent");
  else if (owner.startsWith("k:")) dropLocalPositions((o) => o === owner.slice(2));
}

/** A signed-out page: nobody of this kind is signed in, so remove their stored books (scope "kid" or "parent"). */
export async function purgeStoredBooks(scope: "kid" | "parent") {
  await dropCachedOwners((o) => o.startsWith(scope === "kid" ? "k:" : "p:"));
  dropLocalPositions((o) => (scope === "parent" ? o === "parent" : o !== "parent"));
}

/** Everything stored for any owner, and copies from older versions of the worker. */
export async function clearOfflineBooks() {
  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("litloot-epubs")).map((k) => caches.delete(k)));
    }
  } catch {
    // Cache Storage can be unavailable (private mode); nothing stored then.
  }
  dropLocalPositions((o) => o !== undefined);
  try {
    // epub.js can keep a book copy in IndexedDB when asked to (LitLoot doesn't); remove any such store too.
    const idb = typeof indexedDB !== "undefined" ? indexedDB : null;
    const list = idb && "databases" in idb ? await idb.databases() : [];
    for (const db of list) {
      if (db.name && /epub|litloot|localforage/i.test(db.name)) idb!.deleteDatabase(db.name);
    }
  } catch {
    // ignore
  }
}

/** For a page that is only shown to someone who is not signed in (as that kind of person): remove their stored books. */
export function PurgeStoredBooks({ scope }: { scope: "kid" | "parent" }) {
  useEffect(() => {
    void purgeStoredBooks(scope);
  }, [scope]);
  return null;
}

/** Clears the stored books, then continues to `next` (a fixed in-site path). */
export function ClearOfflineBooks({ next }: { next: string }) {
  useEffect(() => {
    let gone = false;
    const go = () => {
      if (gone) return;
      gone = true;
      window.location.replace(next);
    };
    const timer = window.setTimeout(go, 4000);
    clearOfflineBooks().finally(() => {
      window.clearTimeout(timer);
      go();
    });
    return () => window.clearTimeout(timer);
  }, [next]);
  return null;
}
