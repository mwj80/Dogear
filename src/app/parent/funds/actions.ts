"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { stripe, hasStripe } from "@/lib/stripe";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isHouseholdFrozen } from "@/lib/fraud";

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
