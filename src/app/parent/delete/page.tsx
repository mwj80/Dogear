import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { countUsedCards } from "@/lib/recent-used-cards";
import { deleteAccount } from "./actions";

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export default async function DeleteAccountPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; refunded?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const error = String(params.error ?? "");
  const refundedParam = Number(params.refunded ?? 0);
  const refunded = Number.isFinite(refundedParam) && refundedParam > 0 ? Math.floor(refundedParam) : 0;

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
  const usedCards = await countUsedCards(household.household_id);
  // P332: a leftover balance no longer blocks deleting: it is refunded to the card first.
  const blocked = open > 0 || usedCards > 0;

  return (
    <main style={{ maxWidth: 480, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href="/parent">Back to dashboard</Link>
      </header>
      <h1>Delete account</h1>
      <p>
        Deleting permanently removes your household, kids, reading progress, and rewards. It is final and cannot be undone. A record of payments, refunds, and gift cards is kept for fraud prevention and accounting.
      </p>
      <p>
        Available balance: {money(pot)}. Unredeemed gift cards: {open}.
      </p>
      {usedCards > 0 && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-used-cards="">
          <p className="overdue">
            {usedCards === 1 ? "A gift card was" : `${usedCards} gift cards were`} sent from this account. To protect against payment fraud, accounts that have sent gift cards can't be deleted here. Contact support at admin@litloot.net if you need help.
          </p>
        </div>
      )}
      {open > 0 && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">
            You still have {open} unredeemed gift card{open === 1 ? "" : "s"}{pot > 0 ? ` and ${money(pot)} available` : ""}. Wait for or redeem the cards, or email support at admin@litloot.net, before you can delete.
          </p>
        </div>
      )}
      {pot > 0 && !blocked && (
        <div className="card" data-delete-refund="">
          <p>
            Your leftover balance of {money(pot)} will be refunded to the card you used to add funds before your account is deleted. Refunds take 5–10 business days to show up on your statement. Deleting is final.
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
      {error === "refund" && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-refund-error="">
          <p className="overdue">
            We couldn&apos;t refund your whole balance to your card automatically, so nothing was deleted.{refunded > 0 ? ` ${money(refunded)} was refunded to your card (it takes 5–10 business days to show up).` : ""} Balance still in your account: {money(pot)}. Email admin@litloot.net and we&apos;ll refund the rest and finish deleting your account.
          </p>
        </div>
      )}
      {error === "refund_pending" && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-refund-pending="">
          <p className="overdue">
            A refund to your card is still processing, so your account can&apos;t be deleted yet. Nothing was deleted. Try again later, or email admin@litloot.net.
          </p>
        </div>
      )}
      {error === "frozen" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">
            This account has a payment issue under review, so it can't be deleted yet. Contact support at admin@litloot.net. Nothing was deleted.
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
