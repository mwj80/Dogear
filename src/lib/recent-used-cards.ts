import { sql } from "./db";

/**
 * Card disputes can arrive up to about 120 days after a payment. Gift cards a
 * parent or kid marked "Reward used" (release status 'sent') inside that window
 * keep the account from being self-deleted, so a later chargeback still finds
 * the family (security audit H2/H4). Reads the used state only.
 */
export const USED_CARD_DELETE_WINDOW_DAYS = 120;

export async function countRecentUsedCards(householdId: string) {
  const db = sql();
  const rows = await db`
    SELECT count(*)::int AS n
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${householdId}::uuid
      AND rr.status = 'sent'
      AND COALESCE(rr.ordered_at, rr.sent_at, rr.created_at) >= now() - make_interval(days => ${USED_CARD_DELETE_WINDOW_DAYS})
  `;
  return Number((rows[0] as { n?: number } | undefined)?.n ?? 0);
}
