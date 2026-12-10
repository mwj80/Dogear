import { sql } from "./db";
import { stripe } from "./stripe";
import { releaseAwaitingFunds, processHeldReleases } from "./check-unlocks";

/**
 * P292: give a family back what a dispute took from it, after LitLoot WON that dispute. Manual (an admin clicks);
 * nothing here listens for new Stripe events and nothing here unfreezes the family.
 *
 * The dispute is read back from Stripe at the moment of the click and must be 'won'. The amount returned is what
 * our own ledger recorded for that dispute (never more), capped by the dispute amount. One credit per dispute: the
 * ledger key '<dispute id>:won' is unique, the write takes the same per-payment lock as every reversal (P280), and
 * the admin audit row is written in the same statement, only when the credit is.
 */
const DISPUTE_ID = /^(dp|du)_[A-Za-z0-9]+$/;

export type RestoreResult = "restored" | "already" | "not_won" | "not_found" | "stripe_error";

export type OpenDisputeRow = {
  dispute_id: string;
  cents: number;
  household_id: string;
  email: string;
  at: string;
  frozen: boolean;
};

/** Disputes our ledger took money for that have not been given back (most recent first). */
export async function unrestoredDisputes(limit = 10): Promise<OpenDisputeRow[]> {
  return (await sql()`
    SELECT l.stripe_ref_id AS dispute_id, l.amount_cents::int AS cents, l.household_id::text AS household_id,
           u.email, l.created_at::text AS at, (h.frozen_at IS NOT NULL) AS frozen
    FROM ledger l
    JOIN households h ON h.id = l.household_id
    JOIN users u ON u.id = h.parent_user_id
    WHERE l.kind = 'adjust' AND l.amount_cents > 0 AND l.stripe_ref_id ~ '^(dp|du)_'
      AND NOT EXISTS (SELECT 1 FROM ledger w WHERE w.stripe_ref_id = l.stripe_ref_id || ':won')
    ORDER BY l.created_at DESC
    LIMIT ${limit}
  `) as OpenDisputeRow[];
}

/** Stripe's current status for a dispute, or null when it can't be read. */
export async function disputeStatus(disputeId: string): Promise<{ status: string; amount: number } | null> {
  try {
    const d = (await stripe().disputes.retrieve(disputeId)) as { status?: string; amount?: number };
    return { status: String(d.status ?? ""), amount: Number(d.amount ?? 0) };
  } catch {
    return null;
  }
}

export async function restoreWonDispute(o: {
  disputeId: string;
  admin: { clerkUserId: string | null; email: string | null };
}): Promise<RestoreResult> {
  if (!DISPUTE_ID.test(o.disputeId)) return "not_found";
  const db = sql();
  const orig = (await db`
    SELECT note FROM ledger
    WHERE stripe_ref_id = ${o.disputeId} AND kind = 'adjust' AND amount_cents > 0
    LIMIT 1
  `) as { note: string | null }[];
  const sessionId = /(cs_[A-Za-z0-9_]+)\s*$/.exec(String(orig[0]?.note ?? ""))?.[1];
  if (!orig[0] || !sessionId) return "not_found";

  const d = await disputeStatus(o.disputeId);
  if (!d) return "stripe_error";
  if (d.status !== "won") return "not_won";
  if (!Number.isFinite(d.amount) || d.amount <= 0) return "not_found";

  const [, rows] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${`reverse:${sessionId}`}))`,
    db`
    WITH orig AS (
      SELECT household_id, amount_cents, note
      FROM ledger
      WHERE stripe_ref_id = ${o.disputeId} AND kind = 'adjust' AND amount_cents > 0
      LIMIT 1
    ),
    ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note, stripe_ref_id)
      SELECT household_id, 'adjust', -LEAST(amount_cents, ${d.amount}::int), 'Dispute won, credited back: ' || COALESCE(note, ''), ${o.disputeId + ":won"}
      FROM orig
      ON CONFLICT (stripe_ref_id) WHERE stripe_ref_id IS NOT NULL DO NOTHING
      RETURNING household_id, amount_cents
    ),
    upd AS (
      UPDATE households
      SET pot_available_cents = pot_available_cents - ins.amount_cents
      FROM ins
      WHERE households.id = ins.household_id
      RETURNING households.id
    ),
    aud AS (
      INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
      SELECT ins.household_id, ${o.admin.email}, ${o.admin.clerkUserId}, 'dispute_won_restore',
             jsonb_build_object('dispute_id', ${o.disputeId}::text, 'amount_cents', (-ins.amount_cents)::int,
                                'admin_email', ${o.admin.email}::text, 'admin_clerk_user_id', ${o.admin.clerkUserId}::text,
                                'session_id', ${sessionId}::text, 'restored_at', now())
      FROM ins
      RETURNING id
    )
    SELECT ins.household_id::text AS household_id, (-ins.amount_cents)::int AS cents FROM ins
  `
  ]);
  const done = (rows as { household_id: string; cents: number }[])[0];
  if (!done) return "already";
  // A family that is not frozen may now have cards that were waiting on this money (both skip a frozen family).
  try {
    await releaseAwaitingFunds(done.household_id);
    await processHeldReleases(done.household_id);
  } catch (e) {
    console.error("release after won dispute failed", e instanceof Error ? e.message : e);
  }
  return "restored";
}
