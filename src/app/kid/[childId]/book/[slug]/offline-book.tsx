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
    const post = () => {
      navigator.serviceWorker.ready
        .then((reg) => {
          if (!gone) reg.active?.postMessage({ type: "litloot-offline-book", kid, book: JSON.parse(key) });
        })
        .catch(() => {});
    };
    post();
    // P264 (retest 211): ask again when the worker takes over this page (a first visit) and when the connection
    // returns, so a message that arrived too early to be used can't leave the book off the offline shelf.
    navigator.serviceWorker.addEventListener("controllerchange", post);
    window.addEventListener("online", post);
    return () => {
      gone = true;
      navigator.serviceWorker.removeEventListener("controllerchange", post);
      window.removeEventListener("online", post);
    };
  }, [kid, key]);
  return null;
}
