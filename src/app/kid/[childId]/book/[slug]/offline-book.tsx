"use client";

import { useEffect } from "react";

export type OfflineBookInfo = {
  bookId: string;
  slug: string;
  title: string;
  author: string;
  epubPath: string;
  startLocation: number;
  startCfi: string | null;
  initialTotal: number;
  readThis: number;
  readAcross: number;
  today: string;
};

/**
 * P263: lists this book for offline reading on this device (Kid Home and the reader with no connection). Mounted
 * only when the signed-in kid is reading their own book. The service worker stores it only after the server confirms
 * that kid is signed in; nothing about rewards or money is sent.
 */
export function OfflineBook({ kid, book }: { kid: string; book: OfflineBookInfo }) {
  const key = JSON.stringify(book);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let gone = false;
    navigator.serviceWorker.ready
      .then((reg) => {
        if (!gone) reg.active?.postMessage({ type: "litloot-offline-book", kid, book: JSON.parse(key) });
      })
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, [kid, key]);
  return null;
}
