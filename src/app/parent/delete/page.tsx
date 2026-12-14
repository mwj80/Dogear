export const metadata = { title: "Delete account" };

import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { accountEmail, countUndeliveredCards, listDeliveredCards } from "@/lib/delete-cards";
import { sql } from "@/lib/db";
import { deleteAccount } from "./actions";
import { DeleteForm } from "@/app/delete-form";
import { moneyText } from "@/lib/book-pricing";

function money(cents: number) {
  // P445: a negative balance was written $-12.50 here; show it as -$12.50, like the parent dashboard and Add Funds page (P390).
  // Zero and positive amounts are unchanged. Display only.
  return moneyText(cents);
}

export default async function DeleteAccountPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; refunded?: string; p?: string; w?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const error = String(params.error ?? "");
  const refundedParam = Number(params.refunded ?? 0);
  const refunded = Number.isFinite(refundedParam) && refundedParam > 0 ? Math.floor(refundedParam) : 0;

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const pot = Number(household.pot_available_cents ?? 0);
  // P334: created-but-unredeemed cards are listed and emailed (they do not block); cards still being issued do.
  const undelivered = await countUndeliveredCards(household.household_id);
  const inFlight = undelivered.processing + undelivered.waiting;
  const cards = await listDeliveredCards(household.household_id, false);
  const toEmail = cards.length > 0 ? await accountEmail(household.household_id) : null;
  // P332: a leftover balance no longer blocks deleting: it is refunded to the card first.
  // P341: gift cards already marked used no longer block either (their records are archived).
  const blocked = inFlight > 0;
  // P411: teens who signed up on their own and linked to this family keep their own accounts when this one is deleted.
  const teenRows = await sql()`
    SELECT count(*)::int AS n FROM children WHERE household_id = ${household.household_id}::uuid AND linked_at IS NOT NULL
  `;
  const linkedTeens = Number((teenRows[0] as { n?: number } | undefined)?.n ?? 0);

  return (
    <main style={{ maxWidth: 480, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href="/parent">Back to dashboard</Link>
      </header>
      <h1>Delete account</h1>
      <p>
        Deleting permanently removes your household, the kids you added, their reading progress, and rewards. It is final and cannot be undone. A record of payments, refunds, and gift cards is kept for fraud prevention and accounting.
      </p>
      {linkedTeens > 0 && (
        <div className="card" data-delete-teens="">
          <p>
            {linkedTeens === 1 ? "A teen" : `${linkedTeens} teens`} linked to your family will keep their own account, books and reading progress. They will be unlinked from your family, so they no longer use your family&apos;s balance, and the rewards you set for them are removed.
          </p>
        </div>
      )}
      <p>
        Available balance: {money(pot)}. Unredeemed gift cards: {cards.length}.
      </p>
      {inFlight > 0 && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-issuing="">
          <p className="overdue" role="alert">
            {undelivered.processing > 0
              ? "Your reward is still being issued, try again in a few minutes."
              : "A gift card is still waiting to be sent (on hold, or waiting for funds)."}
            {undelivered.processing > 0 && undelivered.waiting > 0 ? " Another is waiting to be sent (on hold, or waiting for funds)." : ""}
            {" "}You can delete your account once {inFlight === 1 ? "it has" : "they have"} been issued. Questions: admin@litloot.net.
          </p>
        </div>
      )}
      {cards.length > 0 && !blocked && (
        <div className="card" data-delete-cards="">
          <p>
            You have {cards.length} gift card{cards.length === 1 ? "" : "s"} that {cards.length === 1 ? "hasn't" : "haven't"} been redeemed yet:
          </p>
          <ul className="reward-list">
            {cards.map((c) => (
              <li key={c.id}>
                {c.kid} · {c.face_value} gift card{c.when ? ` · ${c.when}` : ""}
              </li>
            ))}
          </ul>
          <p>
            When you delete, we email {cards.length === 1 ? "its link or code" : "their links or codes"} to {toEmail ?? "your account email"} first, so you can still use {cards.length === 1 ? "it" : "them"}. If that email can&apos;t be sent, nothing is deleted. Deleting is final.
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
          <p className="overdue" role="alert">Type DELETE exactly to confirm.</p>
        </div>
      )}
      {error === "issuing" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">A reward is still being issued, so nothing was deleted. Try again in a few minutes.</p>
        </div>
      )}
      {error === "cards_email" && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-cards-email-error="">
          <p className="overdue" role="alert">
            We couldn&apos;t email your gift cards, so nothing was deleted{refunded > 0 ? ` (${money(refunded)} was already refunded to your card; it takes 5–10 business days to show up)` : ""}. Try again, or email admin@litloot.net.
          </p>
        </div>
      )}
      {error === "cards_changed" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">Your gift cards changed while we were emailing them, so nothing was deleted. Try again.</p>
        </div>
      )}
      {error === "refund" && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-refund-error="">
          <p className="overdue" role="alert">
            We couldn&apos;t refund your whole balance to your card automatically, so nothing was deleted.{refunded > 0 ? ` ${money(refunded)} was refunded to your card (it takes 5–10 business days to show up).` : ""} Balance still in your account: {money(pot)}. Email admin@litloot.net and we&apos;ll refund the rest and finish deleting your account.
          </p>
        </div>
      )}
      {error === "refund_pending" && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-refund-pending="">
          <p className="overdue" role="alert">
            A refund to your card is still processing, so your account can&apos;t be deleted yet. Nothing was deleted. Try again later, or email admin@litloot.net.
          </p>
        </div>
      )}
      {error === "frozen" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">
            This account has a payment issue under review, so it can&apos;t be deleted yet. Contact support at admin@litloot.net. Nothing was deleted.
          </p>
        </div>
      )}
      {error === "clerk" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">
            Your household data was removed, but the sign-in account may still exist. Contact support so we can finish removing it.
          </p>
        </div>
      )}
      <DeleteForm action={deleteAccount} blocked={blocked} pendingLabel={pot > 0 ? "Refunding and deleting…" : "Deleting…"} />
    </main>
  );
}
