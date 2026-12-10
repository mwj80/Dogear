"use client";

import { useEffect } from "react";

/**
 * P261: what this browser keeps of the books read on it. The service worker (public/sw.js) stores book files
 * in Cache Storage and answers from there before the server checks who is signed in, and the reader keeps
 * each book's last spot (ll-pos:<kid>:<book>) and page-size estimate (ll-spl:<kid>:<book>) in localStorage.
 * All of it is removed at sign-out so the next person on this browser can't open those books or see which
 * books were read. Font size and night mode (litloot-font / litloot-night) are display settings and stay.
 */
export async function clearOfflineBooks() {
  try {
    if (typeof caches !== "undefined") {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k.startsWith("litloot-epubs")).map((k) => caches.delete(k)));
    }
  } catch {
    // Cache Storage can be unavailable (private mode); nothing stored then.
  }
  try {
    const drop: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith("ll-pos:") || k.startsWith("ll-spl:"))) drop.push(k);
    }
    for (const k of drop) localStorage.removeItem(k);
  } catch {
    // localStorage blocked: nothing stored then.
  }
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
