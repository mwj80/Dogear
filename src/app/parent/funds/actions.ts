"use server";

import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { stripe } from "@/lib/stripe";
import { paymentsReady } from "@/lib/config-safety";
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
/** P243: most checkouts one family's pre-check reads (the per-day start limit is 30, so this is never reached in
 *  normal use). Past it the check fails closed, as before. */
const SESSION_SCAN_MAX = 60;

/** P243: every Checkout session LitLoot opens is noted under its family (in kid_sign_in_attempts, the shared
 *  key + time table; rows older than a day are pruned, which matches the 24 h window read here). */
function checkoutSessionKeyPrefix(householdId: string) {
  return `cosess:${householdId}:`;
}

/**
 * Money from this household's Checkout sessions of the last day that Stripe has
 * taken or may still take, but that is not in the ledger yet. Open sessions are
 * expired (one open checkout per new family); a session that can't be expired
 * any more, or is complete and paid without a ledger row, counts.
 * P190: returns null when the scan could not be completed. The caller then fails closed for the cap.
 * P243: reads only this family's own sessions (noted when each one was opened), not every LitLoot checkout of
 * the day. Before, the scan listed all sessions site-wide and gave up past 500 per status, which would have
 * stopped every new family from adding funds once LitLoot had more than 500 checkouts in a day.
 */
async function unlandedCheckoutCents(householdId: string): Promise<number | null> {
  try {
    const prefix = checkoutSessionKeyPrefix(householdId);
    const noted = (await sql()`
      SELECT DISTINCT substr(key, ${prefix.length + 1}) AS sid
      FROM kid_sign_in_attempts
      WHERE left(key, ${prefix.length}) = ${prefix}
        AND created_at > now() - interval '24 hours'
    `) as { sid: string }[];
    if (noted.length > SESSION_SCAN_MAX) return null;
    let cents = 0;
    const paid: { id: string; cents: number }[] = [];
    for (const { sid } of noted) {
      const s = await stripe().checkout.sessions.retrieve(sid);
      if (s.metadata?.household_id !== householdId) continue;
      const amount = Number(s.amount_total ?? 0);
      if (s.status === "open") {
        try {
          await stripe().checkout.sessions.expire(s.id);
        } catch {
          cents += amount;
        }
      } else if (s.status === "complete" && s.payment_status === "paid") {
        paid.push({ id: s.id, cents: amount });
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

/**
 * P573: checkout starts for one family take turns. Two submits at the same moment used to both scan the family's
 * earlier checkouts before either had noted its new session, so a new family's "one open checkout at a time" rule
 * (and the cap check that counts unfinished checkouts) missed the other submit, and both sessions stayed open.
 *
 * The database is reached over Neon's HTTP driver, where a transaction is one batch and ends with it, so a
 * pg_advisory_xact_lock cannot stay held across the Stripe calls in the middle (the scan, the create and the note).
 * Instead the turn is a short lease row in kid_sign_in_attempts (key checkoutlease:<household>): claiming it takes the
 * per-family advisory lock checkout:<household> only for that one short transaction, checks for a live lease and
 * inserts its own, so two claims can never both win. No connection or transaction stays open while Stripe is called.
 * The lease is deleted when the turn ends. A lease older than CHECKOUT_LEASE_SECONDS (a request that died mid-way) is
 * ignored, so a crash cannot block the family for long. A submit that cannot get its turn within
 * CHECKOUT_LEASE_WAIT_MS opens nothing and goes back to the funds page as busy.
 */
const CHECKOUT_LEASE_SECONDS = 60;
const CHECKOUT_LEASE_WAIT_MS = 20_000;

async function claimCheckoutTurn(householdId: string): Promise<string | null> {
  const db = sql();
  const key = `checkoutlease:${householdId}`;
  const [, claimed] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${`checkout:${householdId}`}))`,
    db`
      INSERT INTO kid_sign_in_attempts (key)
      SELECT ${key}
      WHERE NOT EXISTS (
        SELECT 1 FROM kid_sign_in_attempts
        WHERE key = ${key} AND created_at > now() - make_interval(secs => ${CHECKOUT_LEASE_SECONDS})
      )
      RETURNING id::text AS id
    `
  ]);
  return (claimed as { id: string }[])[0]?.id ?? null;
}

async function takeCheckoutTurn(householdId: string): Promise<string | null> {
  const deadline = Date.now() + CHECKOUT_LEASE_WAIT_MS;
  for (;;) {
    const id = await claimCheckoutTurn(householdId);
    if (id) return id;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function releaseCheckoutTurn(leaseId: string) {
  try {
    await sql()`DELETE FROM kid_sign_in_attempts WHERE id = ${leaseId}::uuid`;
  } catch (e) {
    // Left behind, it stops counting after CHECKOUT_LEASE_SECONDS.
    console.error("checkout turn release failed", e instanceof Error ? e.message : e);
  }
}

export async function createCheckoutSession(formData: FormData) {
  if (!paymentsReady()) {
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
  // P573: from the unfinished-checkout scan through noting the new session, one checkout start per family at a time.
  const turn = await takeCheckoutTurn(household.household_id);
  if (!turn) redirect("/parent/funds?error=busy");
  try {
    return await startCheckoutSession({ householdId: household.household_id, email, cents, inWindow: Boolean(w?.in_window), loaded: Number(w?.loaded ?? 0) });
  } finally {
    await releaseCheckoutTurn(turn);
  }
}

async function startCheckoutSession(o: { householdId: string; email: string; cents: number; inWindow: boolean; loaded: number }) {
  const { cents } = o;
  const household = { household_id: o.householdId };
  const w = { in_window: o.inWindow, loaded: o.loaded };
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
      customer_email: o.email,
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

  // P243: note the session under this family so the next pre-check reads only this family's checkouts. If it
  // cannot be noted, the session is closed again and nothing is opened (fail closed, like the check itself).
  try {
    await sql()`INSERT INTO kid_sign_in_attempts (key) VALUES (${checkoutSessionKeyPrefix(household.household_id) + session.id})`;
  } catch (e) {
    console.error("checkout session note failed", e instanceof Error ? e.message : e);
    await stripe().checkout.sessions.expire(session.id).catch(() => {});
    redirect("/parent/funds?error=checkcheck");
  }

  if (!session.url) redirect("/parent/funds?error=stripe");
  redirect(session.url);
}
