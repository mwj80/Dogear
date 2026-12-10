"use client";

import { useEffect } from "react";
import { dropOwnerPositions, keepOnlySignedIn } from "./clear-offline-books";

export function RegisterSW() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {});
    // P262: the worker tells open pages who is signed in (and what it removed) so the reading spots kept in
    // localStorage follow the same rule as the stored book files.
    const onMessage = (e: MessageEvent) => {
      const d = e.data as { type?: string; kid?: string | null; parent?: boolean; owner?: string } | null;
      if (d?.type === "litloot-keep") keepOnlySignedIn(d);
      else if (d?.type === "litloot-drop" && typeof d.owner === "string") dropOwnerPositions(d.owner);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    // P263: on each page load and whenever the connection comes back, the worker checks who is signed in, removes
    // anything kept for anyone else, and sends that kid's reading saves made while offline.
    const sync = () => {
      navigator.serviceWorker.ready.then((reg) => reg.active?.postMessage({ type: "litloot-sync" })).catch(() => {});
    };
    sync();
    window.addEventListener("online", sync);
    return () => {
      navigator.serviceWorker.removeEventListener("message", onMessage);
      window.removeEventListener("online", sync);
    };
  }, []);
  return null;
}
