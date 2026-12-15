"use client";

import { useState } from "react";

export default function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  // P523: when the browser refuses to copy (clipboard blocked or unavailable), the code/link itself is shown so it can
  // still be copied by hand; before, the button just did nothing and the code was nowhere on the page.
  const [failed, setFailed] = useState(false);
  const isLink = /^https?:\/\//i.test(code);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setFailed(false);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setFailed(true);
    }
  }

  async function open() {
    if (!isLink) return;
    try {
      const { Capacitor } = await import("@capacitor/core");
      if (Capacitor.isNativePlatform()) {
        const { Browser } = await import("@capacitor/browser");
        await Browser.open({ url: code });
        return;
      }
    } catch {
      // Not running in the native shell, or plugin unavailable
    }
    window.open(code, "_blank", "noopener,noreferrer");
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
      {failed && (
        <span role="alert" style={{ fontSize: "0.85rem" }}>
          Couldn&apos;t copy automatically. {isLink ? "Link" : "Code"}:{" "}
          <span style={{ userSelect: "all", overflowWrap: "anywhere", fontWeight: 600 }}>{code}</span>
        </span>
      )}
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
