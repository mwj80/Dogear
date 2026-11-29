"use client";

import { useEffect, useState } from "react";

export default function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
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
      You’re offline. Books you’ve already opened may still work. Progress will sync when you’re back online.
    </div>
  );
}
