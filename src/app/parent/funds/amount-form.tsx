"use client";

import { createCheckoutSession } from "./actions";
import { SubmitButton } from "@/app/submit-button";

export function AmountForm() {
  return (
    <form action={createCheckoutSession} className="stack">
      <label>
        Amount
        <span style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}>
          <span>$</span>
          <input name="dollars" type="number" min="1" max="500" step="1" defaultValue="10" required style={{ flex: 1 }} />
        </span>
      </label>
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        {[5, 10, 20].map((n) => (
          <button
            key={n}
            type="button"
            className="btn secondary"
            style={{ minWidth: "4rem" }}
            onClick={(e) => {
              const form = (e.target as HTMLButtonElement).closest("form");
              const input = form?.querySelector('input[name="dollars"]') as HTMLInputElement | null;
              if (input) input.value = String(n);
            }}
          >
            ${n}
          </button>
        ))}
      </div>
      <p className="muted" style={{ margin: 0 }}>$1 to $500. Charged as “LitLoot balance.”</p>
      {/* P531: a second tap while the first is still opening Stripe used to start a second checkout, and a new family's
          second checkout cancels the first (one open checkout at a time), which could leave the parent on an expired
          Stripe page. The button now turns into "Opening payment…" and can't be pressed again until the page changes. */}
      <SubmitButton pendingLabel="Opening payment…">Continue to payment</SubmitButton>
    </form>
  );
}
