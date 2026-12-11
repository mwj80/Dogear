"use client";

import { useState } from "react";
import { openOutside, requestGrownUpCheck } from "@/app/app-gate";

export default function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const isLink = /^https?:\/\//i.test(code);

  // M6 Batch 2: in the iPhone app a grown-up check comes first (requestGrownUpCheck is a no-op in browsers).
  async function copy() {
    if (!(await requestGrownUpCheck())) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  async function open() {
    if (!isLink) return;
    if (!(await requestGrownUpCheck())) return;
    // In the native shell: Safari view (Capacitor Browser); otherwise a new tab, as before.
    await openOutside(code);
  }

  return (
    <span style={{ display: "inline-flex", gap: "0.35rem", alignItems: "center", flexWrap: "wrap" }}>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={copy}
        title={isLink ? "Copy the redemption link" : "Copy the code"}
      >
        {copied ? "Copied" : isLink ? "Copy Link" : "Copy Code"}
      </button>
      {isLink && (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={open}
          title="Open the gift-card page"
        >
          Open
        </button>
      )}
    </span>
  );
}
