import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { countRecentUsedCards, USED_CARD_DELETE_WINDOW_DAYS } from "@/lib/recent-used-cards";
import { deleteAccount } from "./actions";

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export default async function DeleteAccountPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const error = String(params.error ?? "");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  const pot = Number(household.pot_available_cents ?? 0);
  const openRows = await db`
    SELECT count(*)::int AS n
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${household.household_id}::uuid
      AND (
        rr.status IN ('pending', 'awaiting_funds', 'ordering', 'held')
        OR (rr.status = 'unmatched' AND rr.code IS NOT NULL AND rr.code <> '')
      )
  `;
  const open = Number((openRows[0] as { n?: number } | undefined)?.n ?? 0);
  const recentUsed = await countRecentUsedCards(household.household_id);
  const blocked = pot > 0 || open > 0 || recentUsed > 0;

  return (
    <main style={{ maxWidth: 480, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href="/parent">Back to dashboard</Link>
      </header>
      <h1>Delete account</h1>
      <p>
        Deleting permanently removes your household, kids, reading progress, and rewards. It cannot be undone, and it is not a refund. A record of payments and gift cards is kept for fraud prevention and accounting.
      </p>
      <p>
        Available balance: {money(pot)}. Unredeemed gift cards: {open}.
      </p>
      {recentUsed > 0 && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-recent-used="">
          <p className="overdue">
            {recentUsed === 1 ? "A gift card was" : `${recentUsed} gift cards were`} sent in the last {USED_CARD_DELETE_WINDOW_DAYS} days. To protect against payment fraud, accounts can be deleted {USED_CARD_DELETE_WINDOW_DAYS} days after their last gift card. Contact support at info@litloot.net if you need help sooner.
          </p>
        </div>
      )}
      {(pot > 0 || open > 0) && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">
            You still have {money(pot)} available{open > 0 ? ` and ${open} unredeemed gift card${open === 1 ? "" : "s"}` : ""}. Spend the balance, wait for or redeem the cards, or email support to ask for a refund before you can delete.
          </p>
        </div>
      )}
      {error === "confirm" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">Type DELETE exactly to confirm.</p>
        </div>
      )}
      {error === "balance" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">
            Still outstanding: {money(pot)} balance, {open} unredeemed gift card{open === 1 ? "" : "s"}. Nothing was deleted.
          </p>
        </div>
      )}
      {error === "frozen" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">
            This account has a payment issue under review, so it can't be deleted yet. Contact support at info@litloot.net. Nothing was deleted.
          </p>
        </div>
      )}
      {error === "clerk" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">
            Your household data was removed, but the sign-in account may still exist. Contact support so we can finish removing it.
          </p>
        </div>
      )}
      <form action={deleteAccount}>
        <label>
          Type DELETE to confirm
          <input name="confirm" autoComplete="off" required disabled={blocked} />
        </label>
        <button type="submit" className="btn" style={{ background: "#c62828" }} disabled={blocked}>
          Delete my account
        </button>
      </form>
    </main>
  );
}
