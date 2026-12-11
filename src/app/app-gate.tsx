"use client";

import { useEffect, useRef, useState } from "react";
import { inAppClient, isAppBlockedPath, isAppGatedPath, APP_NOTE_PATH } from "@/lib/app-shell";

/**
 * M6 Batch 2: grown-up check for the LitLoot iPhone app only (Apple guideline 1.3 / 5.1.4). In a regular browser this
 * component renders nothing and adds no listeners.
 *  - Any link that leaves LitLoot (another site, mailto:, tel:) asks for the check, then opens in Safari
 *    (Capacitor Browser plugin), never inside the app's WebView.
 *  - Links to account deletion ask for the check first.
 *  - Links to funding / book-buying pages go to the neutral note (the middleware does the same for typed URLs).
 *  - requestGrownUpCheck() lets a component (gift-card copy/open) ask for the check.
 * The check is a random multiplication answered by typing the number. Nothing is stored.
 */

type Pending = { resolve: (ok: boolean) => void };
const EVENT = "litloot-grown-up-check";

export function requestGrownUpCheck(): Promise<boolean> {
  if (!inAppClient()) return Promise.resolve(true);
  return new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent<Pending>(EVENT, { detail: { resolve } }));
  });
}

export async function openOutside(url: string) {
  try {
    const { Capacitor } = await import("@capacitor/core");
    if (Capacitor.isNativePlatform()) {
      const { Browser } = await import("@capacitor/browser");
      await Browser.open({ url });
      return;
    }
  } catch {
    // plugin unavailable: fall through
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

function newQuestion() {
  const a = 6 + Math.floor(Math.random() * 7);
  const b = 6 + Math.floor(Math.random() * 7);
  return { a, b };
}

export function AppGate() {
  const [pending, setPending] = useState<Pending | null>(null);
  const [q, setQ] = useState(newQuestion);
  const [answer, setAnswer] = useState("");
  const [wrong, setWrong] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!inAppClient()) return;

    function ask(p: Pending) {
      setQ(newQuestion());
      setAnswer("");
      setWrong(false);
      setPending(p);
    }
    function onAsk(e: Event) {
      const detail = (e as CustomEvent<Pending>).detail;
      if (detail) ask(detail);
    }
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.hasAttribute("data-app-gate-skip")) return;
      const raw = a.getAttribute("href") || "";
      if (raw.startsWith("#") || raw.startsWith("javascript:")) return;
      let url: URL;
      try {
        url = new URL(a.href, window.location.href);
      } catch {
        return;
      }
      const external = url.origin !== window.location.origin;
      if (external) {
        e.preventDefault();
        e.stopPropagation();
        ask({ resolve: (ok) => { if (ok) void openOutside(url.href); } });
        return;
      }
      if (isAppBlockedPath(url.pathname)) {
        e.preventDefault();
        e.stopPropagation();
        window.location.assign(APP_NOTE_PATH);
        return;
      }
      if (isAppGatedPath(url.pathname)) {
        e.preventDefault();
        e.stopPropagation();
        ask({ resolve: (ok) => { if (ok) window.location.assign(url.href); } });
      }
    }
    window.addEventListener(EVENT, onAsk);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener(EVENT, onAsk);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  useEffect(() => {
    if (pending) inputRef.current?.focus();
  }, [pending]);

  if (!pending) return null;

  function close(ok: boolean) {
    const p = pending;
    setPending(null);
    p?.resolve(ok);
  }
  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (Number(answer.trim()) === q.a * q.b) {
      close(true);
    } else {
      setWrong(true);
      setQ(newQuestion());
      setAnswer("");
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ll-gate-title"
      data-testid="grown-up-check"
      style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.55)", display: "flex", alignItems: "center", justifyContent: "center", padding: "1rem" }}
    >
      <form onSubmit={submit} className="card" style={{ maxWidth: "22rem", width: "100%", background: "#fff" }}>
        <h2 id="ll-gate-title" style={{ marginTop: 0 }}>Grown-ups only</h2>
        <p>To continue, type the answer:</p>
        <p style={{ fontSize: "1.4rem", fontWeight: 700, margin: "0.25rem 0 0.75rem" }}>
          {q.a} × {q.b} = ?
        </p>
        <input
          ref={inputRef}
          name="grown-up-answer"
          inputMode="numeric"
          pattern="[0-9]*"
          autoComplete="off"
          value={answer}
          onChange={(e) => setAnswer(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
          aria-label="Answer"
          style={{ width: "100%" }}
        />
        {wrong && <p className="muted" style={{ color: "#b71c1c" }}>That&apos;s not right. Try this one.</p>}
        <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem" }}>
          <button type="submit" className="btn">Continue</button>
          <button type="button" className="btn btn-secondary" onClick={() => close(false)}>Cancel</button>
        </div>
      </form>
    </div>
  );
}
