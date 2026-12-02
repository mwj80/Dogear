"use client";

import { useFormStatus } from "react-dom";
import { addOrBuyBook } from "./purchase-actions";

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn secondary"
      disabled={pending}
      style={{ minHeight: 32, padding: "0.15rem 0.6rem" }}
    >
      {pending ? "Adding…" : label}
    </button>
  );
}

export function AlertBookButton({
  childId,
  bookId,
  priceCents,
  kidName,
  bookTitle,
  returnTo
}: {
  childId: string;
  bookId: string;
  priceCents: number;
  kidName: string;
  bookTitle: string;
  returnTo: string;
}) {
  const price = (priceCents / 100).toFixed(2);
  const label = priceCents > 0 ? `Add for $${price}` : "Add for free";
  return (
    <form
      action={addOrBuyBook}
      style={{ display: "inline" }}
      onSubmit={(event) => {
        if (priceCents <= 0) return;
        const ok = window.confirm(
          `Spend $${price} of your LitLoot balance so ${kidName} gets ${bookTitle}?`
        );
        if (!ok) event.preventDefault();
      }}
    >
      <input type="hidden" name="child_id" value={childId} />
      <input type="hidden" name="book_id" value={bookId} />
      <input type="hidden" name="by" value="parent" />
      <input type="hidden" name="return_to" value={returnTo} />
      <Submit label={label} />
    </form>
  );
}
