"use client";

import { useState } from "react";

export default function CoverTile({ src, title }: { src?: string | null; title: string }) {
  const [broken, setBroken] = useState(!src);
  if (broken) {
    return (
      <div
        style={{
          width: 56,
          height: 84,
          borderRadius: 6,
          flexShrink: 0,
          background: "var(--paper-2, #f3e6c8)",
          color: "var(--ink, #1c1916)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          fontSize: "0.65rem",
          fontWeight: 700,
          padding: "0.2rem",
          lineHeight: 1.15,
          overflow: "hidden"
        }}
      >
        {title}
      </div>
    );
  }
  return (
    <img
      src={src || ""}
      alt=""
      onError={() => setBroken(true)}
      style={{ width: 56, height: 84, objectFit: "cover", borderRadius: 6, flexShrink: 0, background: "#eee" }}
    />
  );
}
