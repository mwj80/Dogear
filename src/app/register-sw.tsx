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
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
  return null;
}
