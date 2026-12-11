import { sql } from "./db";
import { sendEmail } from "./email";

/**
 * P333: a Stripe refund that fails or is canceled AFTER the family deleted its account (for example the leftover
 * balance refunded on delete, P332, later returned by the bank) is otherwise only logged: the ledger rows are gone, so
 * restoreFailedRefund finds nothing to credit back and nothing tells the admins. This emails the admins once per refund
 * and status. It writes nothing except the once-per-refund marker in money_records_archive (the same pattern as the
 * P105 'payment_alert' rows; no schema change), and it never throws, so the webhook still answers 200.
 *
 * Only refunds that belong to a DELETED family are reported: the refund was recorded by the delete itself
 * (archived ledger row with the refund id) or names a household that no longer exists. A live family is left to the
 * existing handling.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUPPORT = "admin@litloot.net";

function adminEmails() {
  const list = (process.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
  return list.length ? list : [SUPPORT];
}

function usd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export async function alertFailedRefundForDeletedFamily(o: {
  refundId: string;
  amountCents: number | null | undefined;
  status: string;
  sessionId: string | null;
  metadataHouseholdId?: string | null;
}): Promise<boolean> {
  try {
    if (!o.refundId || (o.status !== "failed" && o.status !== "canceled")) return false;
    const db = sql();

    // Recorded by a delete: the refund's ledger row was archived when the account was deleted.
    const archived = (await db`
      SELECT household_id::text AS household_id
      FROM money_records_archive
      WHERE source = 'ledger' AND record->>'kind' = 'adjust' AND record->>'stripe_ref_id' = ${o.refundId}
      LIMIT 1
    `) as { household_id: string | null }[];

    let householdId: string | null = archived[0]?.household_id ?? null;
    if (!archived[0]) {
      // Not in the live ledger, and the refund names a household that no longer exists.
      const live = await db`SELECT 1 FROM ledger WHERE stripe_ref_id = ${o.refundId} LIMIT 1`;
      if (live[0]) return false;
      const meta = String(o.metadataHouseholdId ?? "");
      if (!UUID.test(meta)) return false;
      const h = await db`SELECT 1 FROM households WHERE id = ${meta}::uuid LIMIT 1`;
      if (h[0]) return false;
      const load = o.sessionId
        ? await db`SELECT 1 FROM ledger WHERE stripe_session_id = ${o.sessionId} AND kind = 'load' LIMIT 1`
        : [];
      if (load[0]) return false;
      householdId = meta;
    }

    const claimed = await db`
      INSERT INTO money_records_archive (household_id, source, record)
      SELECT ${householdId}::uuid, 'refund_failed_deleted_alert',
             jsonb_build_object('refund_id', ${o.refundId}::text, 'status', ${o.status}::text, 'session_id', ${o.sessionId}::text)
      WHERE NOT EXISTS (
        SELECT 1 FROM money_records_archive
        WHERE source = 'refund_failed_deleted_alert' AND record->>'refund_id' = ${o.refundId} AND record->>'status' = ${o.status}
      )
      RETURNING id
    `;
    if (!claimed[0]) return false;

    const amount = Number(o.amountCents ?? 0);
    const text = [
      `A Stripe refund for a family that has deleted its account was ${o.status}. The money did not go back to the parent's card, and the account no longer exists, so it needs to be settled by hand (for example by contacting the parent).`,
      "",
      `Refund: ${o.refundId}`,
      `Amount: ${amount > 0 ? usd(amount) : "unknown"}`,
      `Status: ${o.status}`,
      `Checkout session: ${o.sessionId ?? "unknown"}`,
      `Deleted household: ${householdId ?? "unknown"}`,
      `Time: ${new Date().toISOString()}`,
      "",
      "The deleted family's payment and refund records are in the money archive."
    ].join("\n");
    for (const to of adminEmails()) {
      await sendEmail({ to, subject: `LitLoot: refund ${o.status} after the account was deleted`, text });
    }
    console.log("refund failed after delete, admins alerted", o.refundId, o.status);
    return true;
  } catch (e) {
    console.error("refund failed after delete alert failed", o.refundId, e instanceof Error ? e.message : e);
    return false;
  }
}
