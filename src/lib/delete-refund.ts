import { sql } from "./db";
import { stripe } from "./stripe";
import { reverseStripeCredit } from "./credit-stripe";
import { freezeHousehold, refundFreezeReason } from "./fraud";

/**
 * P332: when a parent deletes their account with money left, the leftover is refunded to the card first.
 *
 * - The leftover is read here from the database (households.pot_available_cents), never from the browser.
 * - It is refunded across the family's Stripe add-funds payments, newest first. Each refund is capped at what is
 *   still refundable on that payment by our ledger (the load minus every reversal already recorded for its
 *   Checkout session, the same cap reverseStripeCredit uses), so a refund and its ledger row always match.
 * - Every refund carries a Stripe idempotency key built from the session, what was already reversed and the amount,
 *   so a double click or a retry that sees the same state gets the SAME refund back instead of a second one.
 * - Each refund is recorded exactly like a webhook refund (reverseStripeCredit, idempotent on the refund id), so the
 *   later charge.refunded / refund.updated webhook finds it already recorded and does not debit again.
 * - ok is true only when the balance in the database is exactly $0 afterwards, no refund failed, and no recent refund
 *   of this family is still pending at Stripe. Otherwise the caller must NOT delete: refunds that went through stay
 *   recorded, and the family is told to email support.
 */

export type LeftoverRefundResult = {
  ok: boolean;
  /** Cents refunded to the card (succeeded or pending) by this call or a concurrent identical call. */
  refundedCents: number;
  /** Balance left in the database after the refunds. */
  remainingCents: number;
  /** Why ok is false. */
  reason?: "failed" | "pending" | "negative";
};

type LoadRow = { sid: string; amount_cents: number; reversed: number };
type RefundLike = { id?: string; amount?: number | null; status?: string | null };

const PENDING_LOOKBACK_DAYS = 30;
const MAX_PENDING_CHECKS = 10;

function paymentIntentId(pi: unknown): string | null {
  if (typeof pi === "string" && pi) return pi;
  if (pi && typeof pi === "object" && typeof (pi as { id?: unknown }).id === "string") return (pi as { id: string }).id;
  return null;
}

async function potCents(householdId: string) {
  const rows = await sql()`SELECT pot_available_cents FROM households WHERE id = ${householdId}::uuid LIMIT 1`;
  const r = rows[0] as { pot_available_cents?: number | string } | undefined;
  return r ? Number(r.pot_available_cents ?? 0) : 0;
}

/**
 * True when a recent Stripe refund recorded for this family is not settled (pending, or failed/canceled and not yet
 * credited back by the webhook), or Stripe can't tell us. Deleting then could lose track of money: a pending refund
 * that later fails is credited back to a family row that no longer exists.
 */
export async function hasUnsettledRefund(householdId: string): Promise<boolean> {
  const db = sql();
  const rows = (await db`
    SELECT l.stripe_ref_id AS id
    FROM ledger l
    WHERE l.household_id = ${householdId}::uuid AND l.kind = 'adjust' AND l.amount_cents > 0
      AND l.stripe_ref_id LIKE 're\\_%' AND l.stripe_ref_id NOT LIKE '%:failed'
      AND l.created_at > now() - make_interval(days => ${PENDING_LOOKBACK_DAYS})
      AND NOT EXISTS (SELECT 1 FROM ledger f WHERE f.stripe_ref_id = l.stripe_ref_id || ':failed')
    ORDER BY l.created_at DESC
    LIMIT ${MAX_PENDING_CHECKS + 1}
  `) as { id: string }[];
  if (rows.length > MAX_PENDING_CHECKS) return true;
  for (const r of rows) {
    try {
      const refund = (await stripe().refunds.retrieve(r.id)) as RefundLike;
      if (refund.status !== "succeeded") return true;
    } catch (e) {
      console.error("delete refund status check failed", r.id, e instanceof Error ? e.message : e);
      return true;
    }
  }
  return false;
}

export async function refundLeftoverForDelete(householdId: string): Promise<LeftoverRefundResult> {
  const db = sql();
  let remaining = await potCents(householdId);
  let refunded = 0;
  let failed = false;
  let lastRefundId: string | null = null;

  if (remaining > 0) {
    const loads = (await db`
      SELECT l.stripe_session_id AS sid, l.amount_cents::int AS amount_cents,
             COALESCE((
               SELECT SUM(a.amount_cents) FROM ledger a
               WHERE a.kind = 'adjust' AND a.note LIKE '%' || l.stripe_session_id || '%'
             ), 0)::int AS reversed
      FROM ledger l
      WHERE l.household_id = ${householdId}::uuid AND l.kind = 'load' AND l.stripe_session_id IS NOT NULL
      ORDER BY l.created_at DESC, l.id DESC
    `) as LoadRow[];

    for (const load of loads) {
      if (remaining <= 0) break;
      const refundable = Math.max(0, Number(load.amount_cents) - Number(load.reversed));
      const amount = Math.min(remaining, refundable);
      if (amount <= 0) continue;
      let refund: RefundLike | null = null;
      try {
        const session = (await stripe().checkout.sessions.retrieve(load.sid)) as {
          payment_status?: string | null;
          payment_intent?: unknown;
          metadata?: { household_id?: string } | null;
        };
        const pi = paymentIntentId(session.payment_intent);
        if (session.payment_status !== "paid" || !pi || session.metadata?.household_id !== householdId) {
          console.error("delete refund: payment not refundable here", load.sid, session.payment_status, Boolean(pi));
          failed = true;
          continue;
        }
        refund = (await stripe().refunds.create(
          {
            payment_intent: pi,
            amount,
            reason: "requested_by_customer",
            metadata: { purpose: "account_delete", household_id: householdId, session_id: load.sid }
          },
          { idempotencyKey: `acctdel-${load.sid}-${Number(load.reversed)}-${amount}` }
        )) as RefundLike;
      } catch (e) {
        console.error("delete refund failed", load.sid, e instanceof Error ? e.message : e);
        failed = true;
        continue;
      }
      const status = refund?.status ?? null;
      const cents = Number(refund?.amount ?? 0);
      if (!refund?.id || cents <= 0 || (status !== "succeeded" && status !== "pending")) {
        console.error("delete refund not completed", load.sid, refund?.id, status);
        failed = true;
        continue;
      }
      // Recorded the same way the webhook records a refund (idempotent on the refund id). A false return means it
      // was already recorded (a concurrent identical request, or the webhook got there first): still counted.
      await reverseStripeCredit({
        refId: refund.id,
        amountCents: cents,
        sessionId: load.sid,
        note: `Stripe refund ${refund.id} (account delete)`,
        allowNegative: true
      });
      lastRefundId = refund.id;
      refunded += cents;
      remaining -= cents;
    }
  }

  const after = await potCents(householdId);
  if (after < 0) {
    // Money was spent while the refund ran (a gift card ordered at the same moment): the family now owes it.
    // Same as a webhook refund of spent funds: freeze, never delete.
    if (lastRefundId) await freezeHousehold(householdId, refundFreezeReason(lastRefundId));
    return { ok: false, refundedCents: refunded, remainingCents: after, reason: "negative" };
  }
  if (failed || after > 0) return { ok: false, refundedCents: refunded, remainingCents: after, reason: "failed" };
  if (await hasUnsettledRefund(householdId)) return { ok: false, refundedCents: refunded, remainingCents: after, reason: "pending" };
  return { ok: true, refundedCents: refunded, remainingCents: 0 };
}
