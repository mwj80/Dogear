import { sql } from "./db";
import { sendEmail } from "./email";
import { releaseAwaitingFunds, recheckHousehold } from "./check-unlocks";

type Session = {
  id: string;
  amount_total?: number | null;
  payment_status?: string | null;
  metadata?: { household_id?: string; cents?: string } | null;
};

export async function creditStripeSession(session: Session) {
  if (session.payment_status !== "paid") return false;
  const cents = Number(session.amount_total ?? 0);
  const householdId = session.metadata?.household_id;
  if (!cents || cents <= 0 || !householdId) return false;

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
