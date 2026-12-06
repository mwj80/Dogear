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
  if (w?.in_window && Number(w.loaded) + cents > PAYOUT_RULES.newFamilyFundingCapCents) {
    const left = Math.max(0, PAYOUT_RULES.newFamilyFundingCapCents - Number(w.loaded));
    redirect(`/parent/funds?error=cap&left=${left}`);
  }

  const h = await headers();
  const host = (h.get("x-forwarded-host") || h.get("host") || "").split(",")[0].trim();
  const proto = h.get("x-forwarded-proto") || "https";
  const allowed =
    host === "app.litloot.us" ||
    host === "dogear-iota.vercel.app" ||
    host.endsWith(".vercel.app") ||
    host.startsWith("localhost");
  const httpsOk = proto === "https" || host.startsWith("localhost");
  const origin = allowed && httpsOk
    ? `${proto}://${host}`
    : process.env.NEXT_PUBLIC_APP_URL || "https://app.litloot.us";

  const session = await stripe().checkout.sessions.create({
    mode: "payment",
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
    success_url: `${origin}/parent/funds/success?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/parent/funds?canceled=1`
  });

  if (!session.url) redirect("/parent/funds?error=stripe");
  redirect(session.url);
}
