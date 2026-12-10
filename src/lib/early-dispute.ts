import { sql } from "./db";
import { sendEmail } from "./email";
import { freezeHousehold } from "./fraud";
import { stripe } from "./stripe";
import { applyEarlyDisputes } from "./credit-stripe";

/**
 * P116: the dispute (or early fraud warning) beat the checkout credit, so the live ledger has no
 * load row for the session yet and the family looked unknown. The Checkout session's metadata
 * (set by our server when the checkout was created) names the household. If that household
 * exists, freeze it now, park an 'early_dispute' row in money_records_archive (no schema change)
 * so the credit step can record the reversal when it lands, and tell the admins once per event.
 * Returns true when the family was found this way. A Stripe error propagates so the webhook
 * answers 500 and Stripe retries.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function adminEmails() {
  return (process.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
}

export async function handleDisputeBeforeCredit(o: {
  kind: "dispute" | "early fraud warning";
  eventId: string;
  sessionId: string;
  chargeId?: string | null;
  amountCents?: number | null;
}) {
  const session = (await stripe().checkout.sessions.retrieve(o.sessionId)) as {
    payment_status?: string | null;
    amount_total?: number | null;
    metadata?: { household_id?: string } | null;
  };
  const hid = session.metadata?.household_id ?? "";
  if (!UUID.test(hid) || session.payment_status !== "paid") return false;

  const db = sql();
  const live = await db`SELECT 1 FROM households WHERE id = ${hid}::uuid LIMIT 1`;
  if (!live[0]) return false;

  const claimed = await db`
    INSERT INTO money_records_archive (household_id, source, record)
    SELECT ${hid}::uuid, 'early_dispute',
           jsonb_build_object('event_id', ${o.eventId}::text, 'kind', ${o.kind}::text, 'session_id', ${o.sessionId}::text,
                              'amount_cents', ${o.amountCents ?? null}::int, 'charge', ${o.chargeId ?? null}::text)
    WHERE NOT EXISTS (
      SELECT 1 FROM money_records_archive WHERE source = 'early_dispute' AND record->>'event_id' = ${o.eventId}
    )
    RETURNING id
  `;
  await freezeHousehold(hid, `Stripe ${o.kind} ${o.eventId}`);
  // The credit may have landed between the lookup and now; applying twice is harmless.
  await applyEarlyDisputes(o.sessionId);

  if (claimed[0]) {
    const text = [
      `A Stripe ${o.kind} arrived before the payment was credited to the family, so it was matched through the Checkout session.`,
      `Event: ${o.eventId}`,
      o.chargeId ? `Charge: ${o.chargeId}` : "",
      `Checkout session: ${o.sessionId}`,
      o.amountCents ? `Amount: $${(o.amountCents / 100).toFixed(2)}` : "",
      `Household: ${hid}`,
      "The household is frozen. When the payment is credited, the reversal is recorded automatically."
    ].filter(Boolean).join("\n");
    for (const to of adminEmails()) await sendEmail({ to, subject: `LitLoot: ${o.kind} arrived before the payment was credited`, text });
  }
  return true;
}

/**
 * P282: a refund (charge.refunded / refund.updated) can reach us before the payment is credited, e.g. when
 * checkout.session.completed is still being retried after an outage and the success page was never opened. The
 * reversal then found no load row and was dropped, and the late credit gave the family the full refunded amount.
 * Park it like an early dispute (no freeze, no email: a refund is our own action); the credit step applies it.
 * Returns true when parked. A Stripe error propagates so the webhook answers 500 and Stripe retries.
 */
export async function parkRefundBeforeCredit(o: { refundId: string; sessionId: string; amountCents: number }) {
  const db = sql();
  // P287: no "is the payment credited yet?" shortcut here. A credit landing between the failed reversal and that check
  // made the refund look handled when it was not (dropped). The record is parked whenever the refund is not in the
  // ledger yet, then applied: the credit applies parked records after its load is committed, so whichever of the two
  // runs last sees both. Applying is idempotent on the refund id.
  const recorded = await db`SELECT 1 FROM ledger WHERE stripe_ref_id = ${o.refundId} LIMIT 1`;
  if (recorded[0]) return false;
  const session = (await stripe().checkout.sessions.retrieve(o.sessionId)) as {
    payment_status?: string | null;
    metadata?: { household_id?: string } | null;
  };
  const hid = session.metadata?.household_id ?? "";
  if (!UUID.test(hid) || session.payment_status !== "paid") return false;
  const live = await db`SELECT 1 FROM households WHERE id = ${hid}::uuid LIMIT 1`;
  if (!live[0]) return false;
  await db`
    INSERT INTO money_records_archive (household_id, source, record)
    SELECT ${hid}::uuid, 'early_dispute',
           jsonb_build_object('event_id', ${o.refundId}::text, 'kind', 'refund', 'session_id', ${o.sessionId}::text,
                              'amount_cents', ${o.amountCents}::int)
    WHERE NOT EXISTS (
      SELECT 1 FROM money_records_archive WHERE source = 'early_dispute' AND record->>'event_id' = ${o.refundId}
    )
  `;
  console.log("refund before credit parked", o.refundId, o.sessionId);
  // The credit may have landed between the check and now; applying twice is harmless.
  await applyEarlyDisputes(o.sessionId);
  return true;
}

/** P282: a parked (not yet applied) refund failed or was canceled: it must not be applied when the credit lands. */
export async function cancelParkedRefund(refundId: string) {
  const db = sql();
  await db`
    UPDATE money_records_archive
    SET record = record || jsonb_build_object('canceled', true)
    WHERE source = 'early_dispute' AND record->>'event_id' = ${refundId} AND record->>'kind' = 'refund'
  `;
}
