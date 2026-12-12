"use client";

import { useEffect } from "react";

export default function ErrorBoundary({
  error,
  reset
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    document.title = "Something went wrong · LitLoot";
  }, []);
  return (
    <main className="center">
      <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
        <h1>Something went wrong</h1>
        <p>We hit a snag on this page. Try again, or go back and reload the page you were on.</p>
        <p className="muted" style={{ fontSize: "0.85rem" }}>
          If it keeps happening, email admin@litloot.net{error.digest ? ` and mention code ${error.digest}` : ""}.
        </p>
        <div style={{ display: "flex", gap: "0.5rem", justifyContent: "center", marginTop: "1rem" }}>
          <button type="button" className="btn" onClick={() => reset()}>
            Try again
          </button>
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- the error boundary deliberately does a full page load of / (a client-side Link could keep the broken state) */}
          <a href="/" className="btn secondary" style={{ textDecoration: "none" }}>
            Home
          </a>
        </div>
      </div>
    </main>
  );
}
