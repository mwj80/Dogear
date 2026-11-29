"use client";

import { useState } from "react";

export default function CopyCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const isLink = /^https?:\/\//i.test(code);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  function open() {
    if (isLink) window.open(code, "_blank", "noopener,noreferrer");
  }

  return (
    <span style={{ display: "inline-flex", gap: "0.35rem", alignItems: "center", flexWrap: "wrap" }}>
      <button
        type="button"
        className="btn secondary"
        style={{ padding: "0.2rem 0.55rem", fontSize: "0.8rem" }}
        onClick={copy}
        title={isLink ? "Copy the redemption link" : "Copy the code"}
      >
        {copied ? "Copied" : isLink ? "Copy Link" : "Copy Code"}
      </button>
      {isLink && (
        <button
          type="button"
          className="btn secondary"
          style={{ padding: "0.2rem 0.55rem", fontSize: "0.8rem" }}
          onClick={open}
          title="Open the gift-card page in a new tab"
        >
          Open
        </button>
      )}
    </span>
  );
}
