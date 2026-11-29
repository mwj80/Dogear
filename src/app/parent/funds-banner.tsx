"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function FundsBanner({ cents }: { cents: number }) {
  const router = useRouter();
  useEffect(() => {
    if (cents > 0) {
      const url = new URL(window.location.href);
      url.searchParams.delete("funds");
      router.replace(url.pathname + url.search, { scroll: false });
    }
  }, [cents, router]);

  if (cents <= 0) return null;
  return (
    <div className="card" style={{ borderColor: "#2e7d32" }}>
      <p className="unlocked">Added ${(cents / 100).toFixed(2)} to the available balance.</p>
    </div>
  );
}
