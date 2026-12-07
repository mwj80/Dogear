"use client";

import { useEffect, useRef } from "react";

/**
 * P104: a refused kid action (Remove kid, PIN, rename, goal ...) sends the parent
 * back here with ?error=. The page keeps its scroll position, so a banner at the
 * top was easy to miss. Show it as an alert and bring it into view (and to the
 * screen reader) every time the page renders with it.
 */
export function ErrorBanner({ message }: { message: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "auto" });
    el.focus({ preventScroll: true });
  });
  return (
    <div ref={ref} role="alert" tabIndex={-1} className="warning" data-kid-page-error="">
      {message}
    </div>
  );
}
