import { sql } from "./db";
import { sendEmail } from "./email";
import { releaseAwaitingFunds, recheckHousehold } from "./check-unlocks";

type Session = {
  id: string;
  amount_total?: number | null;
  currency?: string | null;
  payment_status?: string | null;
  metadata?: { household_id?: string; cents?: string } | null;
};

export async function creditStripeSession(session: Session) {
  if (session.payment_status !== "paid") return false;
  const currency = String(session.currency ?? "").toLowerCase();
  if (currency !== "usd") return false;
  const cents = Number(session.amount_total ?? 0);
  const householdId = session.metadata?.household_id;
  if (!cents || cents <= 0 || cents > 50000 || !householdId) return false;

  const db = sql();
  const inserted = await db`
    WITH ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note, stripe_session_id)
      VALUES (
        ${householdId}::uuid,
        'load',
        ${cents},
        ${`Stripe ${session.id}`},
        ${session.id}
      )
      ON CONFLICT (stripe_session_id) WHERE stripe_session_id IS NOT NULL DO NOTHING
      RETURNING amount_cents
    )
    UPDATE households
    SET pot_available_cents = pot_available_cents + ins.amount_cents,
        pot_loaded_cents = pot_loaded_cents + ins.amount_cents
    FROM ins
    WHERE households.id = ${householdId}::uuid
    RETURNING ins.amount_cents
  `;
  if (!inserted[0]) return false;

  try {
    const parent = await db`
      SELECT u.email FROM users u
      JOIN households h ON h.parent_user_id = u.id
      WHERE h.id = ${householdId}::uuid
      LIMIT 1
    `;
    const to = (parent[0] as { email?: string } | undefined)?.email;
    if (to) {
      await sendEmail({
        to,
        subject: "LitLoot: funds added",
        text: `$${(cents / 100).toFixed(2)} has been added to your LitLoot balance.`
      });
    }
  } catch (e) {
    console.error("funds email failed", e);
  }

  try {
    await releaseAwaitingFunds(householdId);
  } catch (e) {
    console.error("release awaiting funds failed", e);
  }
  try {
    await recheckHousehold(householdId);
  } catch (e) {
    console.error("recheck after credit failed", e);
  }
  return true;
}


/** Reverse a Stripe refund or dispute. Idempotent on refId. Never takes the pot below 0,
 *  and never reverses more than the original credit minus earlier reversals of the same session. */
export async function reverseStripeCredit(opts: {
  refId: string;
  amountCents: number;
  sessionId: string | null;
  note: string;
}): Promise<boolean> {
  if (!opts.refId || !opts.sessionId || !Number.isFinite(opts.amountCents) || opts.amountCents <= 0) {
    return false;
  }
  const db = sql();
  const load = await db`
    SELECT household_id::text AS household_id, amount_cents
    FROM ledger
    WHERE stripe_session_id = ${opts.sessionId} AND kind = 'load'
    LIMIT 1
  `;
  const row = load[0] as { household_id: string; amount_cents: number } | undefined;
  if (!row) return false;

  const prior = await db`
    SELECT COALESCE(SUM(amount_cents), 0)::int AS reversed
    FROM ledger
    WHERE kind = 'adjust' AND note LIKE ${"%" + opts.sessionId + "%"}
  `;
  const already = Number((prior[0] as { reversed?: number } | undefined)?.reversed ?? 0);
  const remaining = Math.max(0, Number(row.amount_cents) - already);
  if (remaining <= 0) return false;

  const pot = await db`
    SELECT pot_available_cents FROM households WHERE id = ${row.household_id}::uuid LIMIT 1
  `;
  const available = Number((pot[0] as { pot_available_cents?: number } | undefined)?.pot_available_cents ?? 0);
  const debit = Math.min(opts.amountCents, remaining, Math.max(0, available));
  const shortfall = opts.amountCents - debit;
  const note = shortfall > 0
    ? `${opts.note} ${opts.sessionId} shortfall ${shortfall} cents`
    : `${opts.note} ${opts.sessionId}`;

  const inserted = await db`
    WITH ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note, stripe_ref_id)
      VALUES (${row.household_id}::uuid, 'adjust', ${debit}, ${note}, ${opts.refId})
      ON CONFLICT (stripe_ref_id) WHERE stripe_ref_id IS NOT NULL DO NOTHING
      RETURNING amount_cents
    )
    UPDATE households
    SET pot_available_cents = GREATEST(0, pot_available_cents - ins.amount_cents)
    FROM ins
    WHERE households.id = ${row.household_id}::uuid
    RETURNING ins.amount_cents
  `;
  return Boolean(inserted[0]);
}
