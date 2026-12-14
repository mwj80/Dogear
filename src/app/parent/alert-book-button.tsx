"use client";

import { useFormStatus } from "react-dom";
import { addOrBuyBook } from "./purchase-actions";
import { centsText } from "@/lib/book-pricing";

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      className="btn btn-secondary btn-sm"
      disabled={pending}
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
  // P456 (Matt, Dec 14): prices under $1 read as cents (50¢), like the shop; $1 and up unchanged.
  const price = centsText(priceCents);
  const label = priceCents > 0 ? `Add for ${price}` : "Add for free";
  return (
    <form
      action={addOrBuyBook}
      style={{ display: "inline" }}
      onSubmit={(event) => {
        if (priceCents <= 0) return;
        const ok = window.confirm(
          `Spend ${price} of your LitLoot balance so ${kidName} gets ${bookTitle}?`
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
