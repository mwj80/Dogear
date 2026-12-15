"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export function FundsBanner({ cents, held = false, usableText = null }: { cents: number; held?: boolean; usableText?: string | null }) {
  const router = useRouter();
  // P106: keep the amount in state. Once ?funds= is stripped from the URL the server
  // re-renders with cents = 0, which used to remove the message a moment after it appeared.
  const [shown, setShown] = useState(cents);
  // P529: the "can be used for gift card rewards starting ..." line (formatted on the server, ET) is kept the same way.
  const [usable, setUsable] = useState(usableText);
  useEffect(() => {
    if (cents > 0) {
      setShown(cents);
      setUsable(usableText);
      const url = new URL(window.location.href);
      url.searchParams.delete("funds");
      router.replace(url.pathname + url.search, { scroll: false });
    }
  }, [cents, usableText, router]);

  if (shown <= 0) return null;
  // P119: a frozen family (for example a disputed payment) must not be told the money was added.
  if (held) {
    return (
      <div className="card" style={{ borderColor: "#b26a00" }}>
        <p>Your ${(shown / 100).toFixed(2)} payment was received but is on hold while we review it. It is not available to spend yet.</p>
      </div>
    );
  }
  return (
    <div className="card" style={{ borderColor: "#2e7d32" }}>
      <p className="unlocked" role="status">Added ${(shown / 100).toFixed(2)} to the available balance.</p>
      {usable && <p>{usable}</p>}
    </div>
  );
}
