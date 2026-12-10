"use client";

import { useEffect, useState } from "react";

export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  // P264: whether this kid's offline reading counts (the service worker answers for the page's own signed-in kid).
  const [credit, setCredit] = useState(false);

  useEffect(() => {
    const update = () => {
      const off = !navigator.onLine;
      setOffline(off);
      if (off && navigator.serviceWorker?.controller) {
        fetch("/__lit-offline/status", { cache: "no-store" })
          .then((r) => (r.ok && (r.headers.get("content-type") || "").includes("json") ? r.json() : null))
          .then((j: { offlineCredit?: boolean } | null) => setCredit(!!(j && j.offlineCredit === true)))
          .catch(() => setCredit(false));
      }
    };
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      style={{
        background: "#fff3e0",
        color: "#e65100",
        textAlign: "center",
        padding: "0.45rem 1rem",
        fontSize: "0.9rem",
        borderBottom: "1px solid #ffe0b2"
      }}
    >
      {credit
        ? "You’re offline. Your place is saved, and offline reading counts toward rewards up to the daily limit."
        : "You’re offline. Your place is saved, but only reading online earns rewards."}
    </div>
  );
}
