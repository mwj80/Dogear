"use client";

import { updateParentName } from "./actions";

export function ChangeName({ current }: { current: string }) {
  return (
    <form action={updateParentName} style={{ marginTop: "0.5rem", display: "flex", gap: "0.4rem", alignItems: "center", flexWrap: "wrap" }}>
      <label htmlFor="parent-name" className="muted" style={{ fontSize: "0.9rem" }}>
        {current ? "Change name" : "What should we call you?"}
      </label>
      <input
        id="parent-name"
        name="display_name"
        defaultValue={current}
        placeholder="e.g. Mom, Dad, or your name"
        maxLength={60}
        style={{ padding: "0.35rem 0.5rem", minHeight: "44px" }}
      />
      <button type="submit" className="btn secondary">Save</button>
    </form>
  );
}
