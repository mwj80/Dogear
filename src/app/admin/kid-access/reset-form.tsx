"use client";

import { useActionState } from "react";
import type { PinResetState } from "../actions";

/** P135: the reset code is shown once, from the action's reply; reloading the page does not show it again. */
export function ResetForm({
  childId,
  action
}: {
  childId: string;
  action: (prev: PinResetState, formData: FormData) => Promise<PinResetState>;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const mine = state && state.childId === childId ? state : null;
  return (
    <div style={{ marginTop: "0.35rem" }}>
      {mine?.code ? (
        <p style={{ margin: 0, fontWeight: 600 }}>
          PIN reset code: <span style={{ letterSpacing: "0.12em" }}>{mine.code}</span>
          <span className="muted" style={{ display: "block", fontWeight: 400 }}>
            Shown once. Give it only to the kid or their parent. It works once, within 24 hours, at Kid sign in →
            Forgot PIN. Making a new code cancels this one.
          </span>
        </p>
      ) : (
        <form action={formAction}>
          <input type="hidden" name="child_id" value={childId} />
          <button type="submit" className="btn btn-sm" disabled={pending}>
            {pending ? "Making…" : "Make PIN reset code"}
          </button>
          {mine?.error && <span className="overdue" style={{ marginLeft: "0.5rem" }}>{mine.error}</span>}
        </form>
      )}
    </div>
  );
}
