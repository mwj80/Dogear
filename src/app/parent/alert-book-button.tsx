"use client";

import { useFormStatus } from "react-dom";
import { addOrBuyBook } from "./purchase-actions";
import { APP_STORE_NOTE } from "@/lib/app-shell";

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
  const price = (priceCents / 100).toFixed(2);
  const label = priceCents > 0 ? `Add for $${price}` : "Add for free";
  return (
    <>
    {/* M6 Batch 2 (D2): paid book adds are web-only; in the iPhone app a paid button becomes the neutral note.
        A free add ("Add for free") stays in the app; the server re-checks it is free. */}
    {priceCents > 0 && <span className="app-only muted">{APP_STORE_NOTE}</span>}
    <form
      action={addOrBuyBook}
      className={priceCents > 0 ? "web-only" : undefined}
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
    </>
  );
}
