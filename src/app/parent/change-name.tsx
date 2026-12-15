"use client";

import { updateParentName } from "./actions";

export function ChangeName({ current }: { current: string }) {
  return (
    <form action={updateParentName} style={{ marginTop: "0.5rem" }}>
      {/* P320: say plainly that this is the parent's own name: it is sent to Tremendous as the gift card recipient name. */}
      <div style={{ display: "flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap" }}>
      <label htmlFor="parent-name" className="muted" style={{ fontSize: "0.9rem" }}>
        Your name (parent)
      </label>
      <input
        id="parent-name"
        name="display_name"
        defaultValue={current}
        placeholder="e.g. Mom, Dad, or your name"
        maxLength={60}
        required
        aria-describedby="parent-name-help"
        style={{ padding: "0.35rem 0.5rem", minHeight: "44px" }}
      />
      <button type="submit" className="btn secondary">Save</button>
      </div>
      <p id="parent-name-help" className="muted" style={{ fontSize: "0.85rem", margin: "0.35rem 0 0" }}>
        Shown on gift card orders. Use your own name, not your child&apos;s.
      </p>
    </form>
  );
}
