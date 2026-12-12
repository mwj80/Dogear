"use client";

import { useEffect, useRef, useState } from "react";

function coverSrc(src?: string | null) {
  if (!src) return "";
  return src.startsWith("https://www.gutenberg.org/cache/epub/")
    ? src.replace("https://www.gutenberg.org", "https://gutenberg.pglaf.org")
    : src;
}

export default function CoverTile({ src, title }: { src?: string | null; title: string }) {
  const resolved = coverSrc(src);
  const [broken, setBroken] = useState(!resolved);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setBroken(!resolved);
  }, [resolved]);

  useEffect(() => {
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth === 0) setBroken(true);
  }, [resolved]);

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
    // eslint-disable-next-line @next/next/no-img-element -- cover images are arbitrary remote URLs (Google Books, uploads); next/image would need remotePatterns and changes loading/layout
    <img
      ref={imgRef}
      src={resolved}
      alt=""
      onError={() => setBroken(true)}
      style={{ width: 56, height: 84, objectFit: "cover", borderRadius: 6, flexShrink: 0, background: "#eee" }}
    />
  );
}
