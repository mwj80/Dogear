"use client";

import { SubmitButton } from "@/app/submit-button";

export function PinForm({
  childId,
  hasPin,
  action
}: {
  childId: string;
  hasPin: boolean;
  action: (formData: FormData) => void;
}) {
  return (
    <form action={action} className="stack">
      <input type="hidden" name="child_id" value={childId} />
      <label>
        {hasPin ? "New PIN" : "PIN"}
        <input
          name="pin"
          type="password"
          required
          inputMode="numeric"
          pattern="[0-9]{4}"
          maxLength={4}
          placeholder="4 digits"
        />
      </label>
      <SubmitButton className="btn secondary" pendingLabel="Saving…">
        {hasPin ? "Change PIN" : "Set PIN"}
      </SubmitButton>
    </form>
  );
}
