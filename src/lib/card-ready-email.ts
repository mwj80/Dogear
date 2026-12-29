import { sql } from "./db";
import { sendEmail } from "./email";
import { isHouseholdFrozen } from "./fraud";
import { NOTICE_NAME_MAX, noticeName } from "./notice-text";

/** P338: where the parent sees and sends gift cards. */
export const PARENT_DASHBOARD_URL = "https://app.litloot.us/parent";

/**
 * P338: tell the parent a gift card is ready (it just became 'pending' with its link). Once per card: a
 * 'card_ready_email' marker row in money_records_archive (the same once-only pattern as 'payment_alert'; no schema
 * change) is claimed first, and only the call that claims it sends. Nothing is sent for a card that is not pending
 * any more (a freeze cancelled it) or for a frozen family. The email has no code or link to the card itself, only the
 * kid's name, the amount and a link to the dashboard. Never throws: the card is already saved.
 */
export async function sendCardReadyEmail(releaseId: string): Promise<boolean> {
  try {
    const db = sql();
    const rows = (await db`
      SELECT c.household_id::text AS household_id, c.display_name, rr.amount_cents, u.email
      FROM reward_releases rr
      JOIN children c ON c.id = rr.child_id
      JOIN households h ON h.id = c.household_id
      LEFT JOIN users u ON u.id = h.parent_user_id
      WHERE rr.id = ${releaseId}::uuid AND rr.status = 'pending'
      LIMIT 1
    `) as { household_id: string; display_name: string | null; amount_cents: number | null; email: string | null }[];
    const card = rows[0];
    if (!card || !card.email) return false;
    if (await isHouseholdFrozen(card.household_id)) return false;
    const claimed = await db`
      INSERT INTO money_records_archive (household_id, source, record)
      SELECT ${card.household_id}::uuid, 'card_ready_email', jsonb_build_object('release_id', ${releaseId}::text)
      WHERE NOT EXISTS (
        SELECT 1 FROM money_records_archive WHERE source = 'card_ready_email' AND record->>'release_id' = ${releaseId}::text
      )
      RETURNING id
    `;
    if (!claimed[0]) return false;
    // P355: the kid's name goes through the shared notice-name cleaner (one line, no invisible characters, 40 characters).
    const name = noticeName(card.display_name, NOTICE_NAME_MAX, "your kid");
    const amount = Number(card.amount_cents) > 0 ? ` $${(Number(card.amount_cents) / 100).toFixed(2)}` : "";
    await sendEmail({
      to: card.email,
      subject: `LitLoot: ${name}'s loot is ready`,
      text: `${name}'s${amount} loot (a digital gift card) is ready.\n\nOpen your LitLoot dashboard to see it and send it to ${name}:\n${PARENT_DASHBOARD_URL}`
    });
    return true;
  } catch (e) {
    console.error("card ready email failed", releaseId, e instanceof Error ? e.message : e);
    return false;
  }
}
