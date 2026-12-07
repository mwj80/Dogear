import { sql } from "./db";

/**
 * (File name kept from P101; since P104 it counts all used cards, not only recent ones.)
 * Gift cards a parent or kid marked "Reward used" (release status 'sent'). While a
 * household has any, the account can't be self-deleted, so a later chargeback can
 * still find the family (security audit H2/H4). Matt made this permanent (P104,
 * Dec 6): there is no time window. Reads the used state only.
 */
export async function countUsedCards(householdId: string) {
  const db = sql();
  const rows = await db`
    SELECT count(*)::int AS n
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${householdId}::uuid
      AND rr.status = 'sent'
  `;
  return Number((rows[0] as { n?: number } | undefined)?.n ?? 0);
}
