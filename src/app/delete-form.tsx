"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";

/**
 * P333: the confirm box and delete button of the parent and teacher delete pages. While the delete runs (a few seconds,
 * longer when a leftover balance is refunded first) both are disabled and the button says what is happening, so a
 * second click can't be sent. blocked keeps the page's existing block (gift cards, used cards, teacher who is a parent).
 * Disabling the input on click does not drop its value: the browser collects the form data before React re-renders.
 * P344: the button also stays disabled until the box holds DELETE (spaces around it ignored, capitals required), the same
 * rule the server actions already apply. The server check is what actually guards the delete.
 */
export function DeleteForm({
  action,
  blocked = false,
  pendingLabel
}: {
  action: (formData: FormData) => void | Promise<void>;
  blocked?: boolean;
  pendingLabel: string;
}) {
  return (
    <form action={action}>
      <Fields blocked={blocked} pendingLabel={pendingLabel} />
    </form>
  );
}

function Fields({ blocked, pendingLabel }: { blocked: boolean; pendingLabel: string }) {
  const { pending } = useFormStatus();
  const [typed, setTyped] = useState("");
  const confirmed = typed.trim() === "DELETE";
  return (
    <>
      <label>
        Type DELETE to confirm
        <input name="confirm" autoComplete="off" required disabled={blocked || pending} onChange={(e) => setTyped(e.target.value)} />
      </label>
      <button
        type="submit"
        className="btn"
        style={{ background: "#c62828" }}
        disabled={blocked || pending || !confirmed}
        aria-busy={pending}
        data-delete-pending={pending ? "" : undefined}
      >
        {pending ? pendingLabel : "Delete my account"}
      </button>
    </>
  );
}
