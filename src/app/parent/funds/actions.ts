"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { stripe, hasStripe } from "@/lib/stripe";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isHouseholdFrozen } from "@/lib/fraud";
import { sql } from "@/lib/db";
import { PAYOUT_RULES } from "@/lib/payout-rules";
import { checkoutReturnOrigin } from "@/lib/checkout-origin";
import { claimAttempts } from "@/lib/rate-limit";
import { fail } from "@/lib/form-error";

const CHECKOUT_EXPIRES_SECONDS = 32 * 60;
/** P190: checkouts a family may start (Stripe session created) per hour and per day. A cancel and
 *  a new try stays well inside this; a script opening dozens does not. */
const CHECKOUT_LIMITS = { perHour: 10, perDay: 30 } as const;
/** How many sessions per status the open-checkout scan reads before it gives up (fails closed). */
const SESSION_SCAN_MAX = 500;

/**
 * Money from this household's Checkout sessions of the last day that Stripe has
 * taken or may still take, but that is not in the ledger yet. Open sessions are
 * expired (one open checkout per new family); a session that can't be expired
 * any more, or is complete and paid without a ledger row, counts.
 * P190: returns null when the scan could not be completed (Stripe could not be listed, or there
 * were more than SESSION_SCAN_MAX sessions to read). The caller then fails closed for the cap.
 */
async function unlandedCheckoutCents(householdId: string): Promise<number | null> {
  try {
    const since = Math.floor(Date.now() / 1000) - 24 * 3600;
    let cents = 0;
    const paid: { id: string; cents: number }[] = [];
    for (const status of ["open", "complete"] as const) {
      let seen = 0;
      for await (const s of stripe().checkout.sessions.list({ status, created: { gte: since }, limit: 100 })) {
        if (++seen > SESSION_SCAN_MAX) return null;
        if (s.metadata?.household_id !== householdId) continue;
        const amount = Number(s.amount_total ?? 0);
        if (status === "open") {
          try {
            await stripe().checkout.sessions.expire(s.id);
          } catch {
            cents += amount;
          }
        } else if (s.payment_status === "paid") {
          paid.push({ id: s.id, cents: amount });
        }
      }
    }
    if (paid.length) {
      const rows = (await sql()`
        SELECT stripe_session_id FROM ledger
        WHERE household_id = ${householdId}::uuid AND kind = 'load'
          AND stripe_session_id = ANY(${paid.map((p) => p.id)}::text[])
      `) as { stripe_session_id: string }[];
      const landed = new Set(rows.map((r) => r.stripe_session_id));
      for (const p of paid) if (!landed.has(p.id)) cents += p.cents;
    }
    return cents;
  } catch (e) {
    console.error("open checkout check failed", e);
    return null;
  }
}

export async function createCheckoutSession(formData: FormData) {
  if (!hasStripe()) {
    redirect("/parent/funds?error=stripe");
  }
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const raw = String(formData.get("dollars") ?? "").trim();
  const dollars = Number(raw);
  if (!Number.isFinite(dollars) || !Number.isInteger(dollars) || dollars < 1 || dollars > 500) {
    redirect("/parent/funds?error=amount");
  }
  const cents = dollars * 100;

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  if (await isHouseholdFrozen(household.household_id)) {
    redirect("/parent/funds?error=frozen");
  }
  // P91 new-family cap: loads in the first fundingWindowDays after the first load
  // may total at most newFamilyFundingCapCents. Checked before Stripe is opened.
  const window = await sql()`
    WITH first AS (
      SELECT MIN(created_at) AS at FROM ledger
      WHERE household_id = ${household.household_id}::uuid AND kind = 'load'
    )
    SELECT
      (first.at IS NULL OR first.at > now() - make_interval(days => ${PAYOUT_RULES.fundingWindowDays})) AS in_window,
      COALESCE((
        SELECT SUM(amount_cents) FROM ledger l
        WHERE l.household_id = ${household.household_id}::uuid AND l.kind = 'load'
      ), 0)::int AS loaded
    FROM first
  `;
  const w = window[0] as { in_window: boolean; loaded: number } | undefined;
  // P102: unfinished checkouts. A new family keeps one open checkout at a time:
  // older open ones are expired here, and any that can no longer be expired
  // (paid, money not landed yet) count toward the cap.
  const unlanded = w?.in_window ? await unlandedCheckoutCents(household.household_id) : 0;
  // P190: if the earlier checkouts could not be checked, do not treat them as $0 for the cap.
  if (unlanded === null) redirect("/parent/funds?error=checkcheck");
  if (w?.in_window && Number(w.loaded) + unlanded + cents > PAYOUT_RULES.newFamilyFundingCapCents) {
    const left = Math.max(0, PAYOUT_RULES.newFamilyFundingCapCents - Number(w.loaded) - unlanded);
    // P208: the page shows this exact (signed) message; the amount left is no longer a number in the URL that anyone could change.
    fail(
      "/parent/funds",
      `New families can add up to $${(PAYOUT_RULES.newFamilyFundingCapCents / 100).toFixed(0)} in their first ${PAYOUT_RULES.fundingWindowDays} days. You can add up to $${(left / 100).toFixed(0)} more right now.`
    );
  }

  const h = await headers();
  // P181: only the exact LitLoot hosts (and exact localhost / 127.0.0.1 for local development).
  const origin = checkoutReturnOrigin(
    h.get("x-forwarded-host") || h.get("host"),
    h.get("x-forwarded-proto"),
    process.env.NEXT_PUBLIC_APP_URL || "https://app.litloot.us"
  );

  // P190: a modest limit on starting checkouts per family (counted only when a session is opened).
  const limit = await claimAttempts([
    { key: `checkout:hh:${household.household_id}`, max: CHECKOUT_LIMITS.perHour, windowSeconds: 3600 },
    { key: `checkout:hh-day:${household.household_id}`, max: CHECKOUT_LIMITS.perDay, windowSeconds: 86400 }
  ]);
  if (limit.over) redirect("/parent/funds?error=busy");

  let session: Awaited<ReturnType<ReturnType<typeof stripe>["checkout"]["sessions"]["create"]>>;
  try {
    session = await stripe().checkout.sessions.create({
      mode: "payment",
      // P190: card only (3D Secure is requested below). Apple Pay and Google Pay are card wallets.
      payment_method_types: ["card"],
      customer_email: email,
      line_items: [
        {
          price_data: {
            currency: "usd",
            unit_amount: cents,
            product_data: { name: "LitLoot balance" }
          },
          quantity: 1
        }
      ],
      // Ask the card issuer for 3D Secure on every load. If the card does not
      // support it, Stripe proceeds normally; when it authenticates, fraud
      // chargeback liability usually shifts to the issuer.
      payment_method_options: {
        card: { request_three_d_secure: "any" }
      },
      metadata: {
        household_id: household.household_id,
        cents: String(cents)
      },
      // P102: unpaid checkouts die quickly (Stripe's minimum is 30 minutes).
      expires_at: Math.floor(Date.now() / 1000) + CHECKOUT_EXPIRES_SECONDS,
      success_url: `${origin}/parent/funds/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/parent/funds?canceled=1`
    });
  } catch (e) {
    // Stripe refused or could not be reached: this try does not count toward the limit.
    console.error("checkout session create failed", e instanceof Error ? e.message : e);
    await limit.release().catch(() => {});
    redirect("/parent/funds?error=stripe_down");
  }

  if (!session.url) redirect("/parent/funds?error=stripe");
  redirect(session.url);
}
