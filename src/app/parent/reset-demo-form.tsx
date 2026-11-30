"use client";

import { resetDemo } from "./actions";

export function ResetDemoForm() {
  return (
    <form
      action={resetDemo}
      style={{ textAlign: "center", margin: "2.5rem 0 1rem", paddingTop: "1.5rem", borderTop: "1px solid var(--line)" }}
      onSubmit={(e) => {
        if (!confirm("Reset demo data? This clears test progress, rewards, and sets the balance to $40.")) {
          e.preventDefault();
        }
      }}
    >
      <button type="submit" className="btn secondary">
        Reset demo
      </button>
      <p className="muted">
        Clears test data, resets each kid’s reader to the free titles, seeds public-domain books (some free, some 50¢), loads representative rewards, seeds a demo class, and sets balance to $40.
      </p>
    </form>
  );
}
