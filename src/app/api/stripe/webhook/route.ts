import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { creditStripeSession, reverseStripeCredit } from "@/lib/credit-stripe";
import { ensureSchema } from "@/lib/ensure-schema";

export const dynamic = "force-dynamic";

async function sessionIdForPaymentIntent(paymentIntent: string | null | undefined) {
  if (!paymentIntent) return null;
  try {
    const list = await stripe().checkout.sessions.list({
      payment_intent: paymentIntent,
      limit: 1
    });
    return list.data[0]?.id ?? null;
  } catch (err) {
    console.error("session lookup failed", err);
    return null;
  }
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!sig || !secret) {
    return NextResponse.json({ error: "Webhook not configured" }, { status: 400 });
  }

  let event;
  try {
    event = stripe().webhooks.constructEvent(body, sig, secret);
  } catch (err) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  await ensureSchema();

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const session = event.data.object as {
      id: string;
      amount_total?: number | null;
      currency?: string | null;
      payment_status?: string;
      metadata?: { household_id?: string; cents?: string };
    };
    await creditStripeSession(session);
  } else if (event.type === "charge.refunded") {
    const charge = event.data.object as {
      payment_intent?: string | null;
      refunds?: { data?: { id: string; amount: number }[] };
    };
    const sessionId = await sessionIdForPaymentIntent(charge.payment_intent);
    for (const refund of charge.refunds?.data ?? []) {
      if (!refund.id || !refund.amount) continue;
      await reverseStripeCredit({
        refId: refund.id,
        amountCents: refund.amount,
        sessionId,
        note: `Stripe refund ${refund.id}`
      });
    }
  } else if (event.type === "charge.dispute.created") {
    const dispute = event.data.object as {
      id: string;
      amount?: number;
      payment_intent?: string | null;
    };
    const sessionId = await sessionIdForPaymentIntent(dispute.payment_intent);
    if (dispute.id && dispute.amount) {
      await reverseStripeCredit({
        refId: dispute.id,
        amountCents: dispute.amount,
        sessionId,
        note: `Stripe dispute ${dispute.id}`
      });
    }
  }
  // checkout.session.expired and checkout.session.async_payment_failed: no credit
  // was applied (credit requires payment_status=paid), so nothing to reverse.

  return NextResponse.json({ received: true });
}
