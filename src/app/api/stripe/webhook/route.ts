import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { creditStripeSession, restoreFailedRefund, reverseStripeCredit } from "@/lib/credit-stripe";
import { ensureSchema } from "@/lib/ensure-schema";
import { freezeHousehold, householdForSession, isHouseholdPotNegative, refundFreezeReason } from "@/lib/fraud";
import { handleUnknownFamilyPayment } from "@/lib/deleted-family";
import { freezeSameCardHouseholds } from "@/lib/same-card";
import { alertFailedRefundForDeletedFamily } from "@/lib/deleted-refund-alert";

/** P307: no live family to leave out of the same-card search (the paying account was deleted). */
const DELETED_FAMILY = "00000000-0000-0000-0000-000000000000";
import { cancelParkedRefund, handleDisputeBeforeCredit, parkRefundBeforeCredit } from "@/lib/early-dispute";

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

/** "live" for sk_live_ / rk_live_ keys, "test" for sk_test_ / rk_test_, null when unrecognised. */
function stripeKeyMode(key: string | undefined) {
  if (!key) return null;
  if (/^(sk|rk)_live_/.test(key)) return "live";
  if (/^(sk|rk)_test_/.test(key)) return "test";
  return null;
}


type RefundLike = { id?: string; amount?: number; status?: string | null; metadata?: { household_id?: string } | null };

/** P273/P277: record one refund as Stripe reports it NOW (the status comes from the Stripe API, not an event body).
 *  succeeded or pending: reversed (idempotent on the refund id); the family is frozen if the money was spent.
 *  failed or canceled: if it had been recorded while pending, the family is credited back (restoreFailedRefund). */
async function applyRefund(refund: RefundLike, sessionId: string) {
  if (!refund.id) return;
  if (refund.status === "failed" || refund.status === "canceled") {
    await cancelParkedRefund(refund.id);
    const restored = await restoreFailedRefund(refund.id);
    console.log("refund not completed", refund.id, refund.status, restored);
    // P333: nothing restored and the family is gone: tell the admins once (never throws).
    if (!restored) {
      await alertFailedRefundForDeletedFamily({
        refundId: refund.id,
        amountCents: refund.amount,
        status: refund.status,
        sessionId,
        metadataHouseholdId: refund.metadata?.household_id ?? null
      });
    }
    return;
  }
  if ((refund.status !== "succeeded" && refund.status !== "pending") || !refund.amount) {
    console.log("refund skipped", refund.id, refund.status);
    return;
  }
  const applied = await reverseStripeCredit({
    refId: refund.id,
    amountCents: refund.amount,
    sessionId,
    note: `Stripe refund ${refund.id}`,
    allowNegative: true
  });
  console.log("refund applied", refund.id, refund.amount, applied);
  // P282: not recorded because the payment isn't credited yet: park it so the credit applies it.
  if (!applied) await parkRefundBeforeCredit({ refundId: refund.id, sessionId, amountCents: refund.amount });
  // A refund the balance can't cover means the money was already spent
  // (gift cards). Freeze like a dispute. Refunds the balance covers do not freeze,
  // and a redelivered event (applied = false) never freezes again.
  if (applied) {
    const householdId = await householdForSession(sessionId);
    if (householdId && (await isHouseholdPotNegative(householdId))) {
      const frozen = await freezeHousehold(householdId, refundFreezeReason(refund.id));
      console.log("refund freeze", refund.id, frozen);
    }
  }
}

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) console.error("[config] STRIPE_WEBHOOK_SECRET is not set; webhook events are being refused");
  if (!sig || !secret) {
    return NextResponse.json({ error: "Webhook not configured" }, { status: 400 });
  }

  let event;
  try {
    event = stripe().webhooks.constructEvent(body, sig, secret);
  } catch {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  // An event from the other mode (a live event sent to a test deployment, or the reverse)
  // must not move money here. 200 so Stripe does not keep retrying it.
  const keyMode = stripeKeyMode(process.env.STRIPE_SECRET_KEY);
  if (keyMode && typeof event.livemode === "boolean" && event.livemode !== (keyMode === "live")) {
    console.warn("webhook ignored, livemode mismatch", event.id, event.type, event.livemode);
    return NextResponse.json({ received: true, ignored: "livemode mismatch" });
  }

  // P573: a signed event without its data object cannot be handled. Answer 200 (ignored) so Stripe does not keep
  // retrying it; nothing is credited.
  const dataObject = (event.data as { object?: unknown } | undefined)?.object;
  if (!dataObject || typeof dataObject !== "object") {
    console.warn("webhook ignored, missing data.object", event.id, event.type);
    return NextResponse.json({ received: true, ignored: "missing data object" });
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
        payment_intent?: string | { id?: string } | null;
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
          // P273: a PENDING refund counts too. Stripe holds a card refund as pending while it processes or while the
          // Stripe balance can't cover it, and charge.refunded is sent only once, when the refund is created.
          // P277: its later outcome arrives as refund.updated (below); a failed or canceled one listed here is
          // credited back if it had been recorded. Idempotent on the refund id.
          await applyRefund(refund, sessionId);
        }
      }
    } else if (event.type === "refund.updated" || event.type === "charge.refund.updated" || event.type === "refund.failed") {
      // P333: refund.failed is handled like refund.updated (the status is read back from Stripe).
      // P277: a refund changed status (pending -> succeeded / failed / canceled). The event body is not trusted for
      // the status: the refund is read back from Stripe, so only Stripe's current answer can credit a family back.
      const id = (event.data.object as { id?: string }).id;
      if (id) {
        const refund = await stripe().refunds.retrieve(id);
        const pi = typeof refund.payment_intent === "string" ? refund.payment_intent : refund.payment_intent?.id;
        const sessionId = await sessionIdForPaymentIntent(pi);
        if (!sessionId) console.log("refund update skipped, no checkout session", id);
        else await applyRefund(refund, sessionId);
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
        // Freeze first so nothing else pays out while the debt is recorded.
        const householdId = await householdForSession(sessionId);
        if (householdId) {
          const frozen = await freezeHousehold(householdId, `Stripe dispute ${dispute.id}`);
          console.log("dispute freeze", dispute.id, frozen);
        } else {
          // P105: no live family (account deleted, or never credited): look in the archive and alert the admins.
          const chargeId = (dispute as { charge?: string }).charge ?? null;
          // P116: the dispute may have beaten the checkout credit: match the family through the Checkout session.
          const early = await handleDisputeBeforeCredit({ kind: "dispute", eventId: dispute.id, sessionId, amountCents: dispute.amount, chargeId });
          if (early) console.log("dispute before credit", dispute.id);
          else {
            const found = await handleUnknownFamilyPayment({ kind: "dispute", eventId: dispute.id, sessionId, amountCents: dispute.amount, chargeId });
            console.log("dispute without live family", dispute.id, found);
          // P307: a deleted account's payment was disputed. Families still using the same card (for example the same
          // person signed up again with another email) are frozen, exactly as for a live family (P108).
          if (found.found) {
            try {
              const same = await freezeSameCardHouseholds({ householdId: DELETED_FAMILY, sessionId, eventId: dispute.id, kind: "dispute" });
              console.log("dispute without live family same-card", dispute.id, same);
            } catch (err) {
              console.error("same-card freeze failed", dispute.id, err instanceof Error ? err.message : err);
            }
          }
          }
        }
        const applied = await reverseStripeCredit({
          refId: dispute.id,
          amountCents: dispute.amount,
          sessionId,
          note: `Stripe dispute ${dispute.id}`,
          allowNegative: true
        });
        console.log("dispute applied", dispute.id, dispute.amount, applied);
        if (householdId) {
          // P108: other families that paid with the same card are frozen too. Never blocks the dispute above.
          try {
            const same = await freezeSameCardHouseholds({ householdId, sessionId, eventId: dispute.id, kind: "dispute" });
            console.log("dispute same-card", dispute.id, same);
          } catch (err) {
            console.error("same-card freeze failed", dispute.id, err instanceof Error ? err.message : err);
          }
        }
      }
    } else if (event.type === "radar.early_fraud_warning.created") {
      const warning = event.data.object as {
        id: string;
        charge?: string | { id?: string } | null;
        payment_intent?: string | { id?: string } | null;
      };
      const chargeId = typeof warning.charge === "string" ? warning.charge : warning.charge?.id;
      const intentId =
        typeof warning.payment_intent === "string" ? warning.payment_intent : warning.payment_intent?.id;
      const sessionId = await sessionIdForPaymentIntent(intentId);
      const householdId = await householdForSession(sessionId);
      if (sessionId && !householdId) {
        // P105: no live family: look in the archive and alert the admins (no refund: nothing was credited here).
        const early = await handleDisputeBeforeCredit({ kind: "early fraud warning", eventId: warning.id, sessionId, chargeId: chargeId ?? null });
        if (early) console.log("fraud warning before credit", warning.id);
        else {
          const found = await handleUnknownFamilyPayment({ kind: "early fraud warning", eventId: warning.id, sessionId, chargeId: chargeId ?? null });
          console.log("fraud warning without live family", warning.id, found);
          // P307: a deleted account's payment was disputed. Families still using the same card (for example the same
          // person signed up again with another email) are frozen, exactly as for a live family (P108).
          if (found.found) {
            try {
              const same = await freezeSameCardHouseholds({ householdId: DELETED_FAMILY, sessionId, eventId: warning.id, kind: "early fraud warning" });
              console.log("fraud warning without live family same-card", warning.id, same);
            } catch (err) {
              console.error("same-card freeze failed", warning.id, err instanceof Error ? err.message : err);
            }
          }
        }
      } else if (!sessionId || !householdId || !chargeId) {
        console.log("fraud warning skipped, no credited session", warning.id);
      } else {
        const frozen = await freezeHousehold(householdId, `Stripe early fraud warning ${warning.id}`);
        console.log("fraud warning freeze", warning.id, frozen);
        // Refund now: cheaper than a dispute (no dispute fee) and usually prevents one.
        // The idempotency key makes a redelivered event reuse the same refund.
        let refund: { id?: string; amount?: number; status?: string | null } | null = null;
        try {
          refund = await stripe().refunds.create(
            { charge: chargeId, reason: "fraudulent" },
            { idempotencyKey: `efw-refund-${warning.id}` }
          );
        } catch (err) {
          // Already fully refunded or already disputed: the refund or dispute event records the debt.
          console.log("fraud warning refund not made", warning.id, err instanceof Error ? err.message : err);
        }
        if (refund?.id && refund.amount && refund.status !== "failed" && refund.status !== "canceled") {
          const applied = await reverseStripeCredit({
            refId: refund.id,
            amountCents: refund.amount,
            sessionId,
            note: `Stripe refund ${refund.id} (early fraud warning ${warning.id})`,
            allowNegative: true
          });
          console.log("fraud warning refund applied", warning.id, refund.id, refund.amount, applied);
        }
        // P108: other families that paid with the same card are frozen too. Never blocks the work above.
        try {
          const same = await freezeSameCardHouseholds({ householdId, sessionId, eventId: warning.id, kind: "early fraud warning" });
          console.log("fraud warning same-card", warning.id, same);
        } catch (err) {
          console.error("same-card freeze failed", warning.id, err instanceof Error ? err.message : err);
        }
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
