import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { creditStripeSession, reverseStripeCredit } from "@/lib/credit-stripe";
import { ensureSchema } from "@/lib/ensure-schema";

export const dynamic = "force-dynamic";

/** Returns the session id, or null when Stripe has no matching session.
 *  Throws on a Stripe API error so the handler can return 500 and Stripe retries. */
async function sessionIdForPaymentIntent(paymentIntent: string | null | undefined) {
  if (!paymentIntent) return null;
  const list = await stripe().checkout.sessions.list({
    payment_intent: paymentIntent,
    limit: 1
  });
  return list.data[0]?.id ?? null;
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

  try {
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
      const charge = event.data.object as { id: string; payment_intent?: string | null };
      const sessionId = await sessionIdForPaymentIntent(charge.payment_intent);
      if (!sessionId) {
        console.log("refund skipped, no checkout session", charge.id);
      } else {
        const refunds = await stripe().refunds.list({ charge: charge.id, limit: 100 });
        for (const refund of refunds.data) {
          if (refund.status !== "succeeded" || !refund.id || !refund.amount) {
            console.log("refund skipped", refund.id, refund.status);
            continue;
          }
          const applied = await reverseStripeCredit({
            refId: refund.id,
            amountCents: refund.amount,
            sessionId,
            note: `Stripe refund ${refund.id}`
          });
          console.log("refund applied", refund.id, refund.amount, applied);
        }
      }
    } else if (event.type === "charge.dispute.created") {
      const dispute = event.data.object as {
        id: string;
        amount?: number;
        payment_intent?: string | null;
      };
      const sessionId = await sessionIdForPaymentIntent(dispute.payment_intent);
      if (!sessionId) {
        console.log("dispute skipped, no checkout session", dispute.id);
      } else if (dispute.id && dispute.amount) {
        const applied = await reverseStripeCredit({
          refId: dispute.id,
          amountCents: dispute.amount,
          sessionId,
          note: `Stripe dispute ${dispute.id}`
        });
        console.log("dispute applied", dispute.id, dispute.amount, applied);
      }
    }
    // checkout.session.expired and checkout.session.async_payment_failed: no credit
    // was applied (credit requires payment_status=paid), so nothing to reverse.
  } catch (err) {
    console.error("stripe webhook retry", event.type, err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "retry" }, { status: 500 });
  }

  return NextResponse.json({ received: true });
}
