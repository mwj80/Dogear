import { sql } from "./db";
import { findTremendousOrder } from "./tremendous";
import { creditBack, isHouseholdFrozen } from "./fraud";
import { sendEmail } from "./email";

/**
 * P342: a parent gives up on a gift card that couldn't be created and gets its cost back in the family balance.
 *
 * Only a card that shows Retry on /parent: status 'failed', no link or code stored, and not one still waiting for the
 * parent to pick a card ('needs_product'). Tremendous is asked first, the same way the dashboard check does (P336):
 * every external id this card may have been ordered under must come back "no such order". An order that exists, or an
 * answer we can't read (timeout, server error), refuses: the dashboard check links a found order on the next load.
 *
 * Then the card is canceled the same way an admin reject or a freeze cancel does it (status 'canceled', canceled_at)
 * and creditBack puts exactly what the family was charged for it back in the balance (its spends net of shortfall
 * covers already given back; one ledger 'adjust' row per reward). review_result = 'returned' marks who canceled it.
 * The status-guarded claim makes a double click or a replay credit once. Never logs codes.
 */
export const RETURN_CREDIT_NOTE = "Gift card canceled after freeze (credit)";

export type ReturnResult =
  | { ok: true; cents: number; already: boolean }
  | { ok: false; reason: "not_found" | "frozen" | "not_failed" | "order_exists" | "check_failed" };

export const RETURN_MESSAGES: Record<Exclude<ReturnResult, { ok: true }>["reason"], string> = {
  not_found: "We couldn't find that gift card. Refresh the page and try again.",
  frozen: "Your account is paused, so this gift card can't be returned right now. Email admin@litloot.net for help.",
  not_failed: "This gift card is no longer waiting for a retry, so it can't be returned to your balance. Refresh the page to see where it is.",
  order_exists: "This gift card was already created by our gift card provider, so it can't be returned to your balance. Refresh the page in a minute to see it.",
  check_failed: "We couldn't check with our gift card provider just now, so nothing was changed. Try again in a few minutes."
};

function adminEmails() {
  return (process.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
}

async function creditedCents(rewardId: string) {
  const rows = await sql()`
    SELECT COALESCE(SUM(amount_cents), 0)::int AS cents FROM ledger
    WHERE reward_id = ${rewardId}::uuid AND kind = 'adjust' AND note = ${RETURN_CREDIT_NOTE}
  `;
  return Number((rows[0] as { cents?: number } | undefined)?.cents ?? 0);
}

export async function returnFailedCard(householdId: string, releaseId: string): Promise<ReturnResult> {
  const db = sql();
  const rows = await db`
    SELECT rr.id::text AS id, rr.reward_id::text AS reward_id, rr.status, rr.identifier, rr.code,
           rr.review_result, COALESCE(rr.retry_count, 0)::int AS retry_count, COALESCE(rr.amount_cents, 0)::int AS amount_cents
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    JOIN rewards r ON r.id = rr.reward_id
    WHERE rr.id = ${releaseId}::uuid
      AND c.household_id = ${householdId}::uuid
      AND r.household_id = ${householdId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as
    | { id: string; reward_id: string; status: string; identifier: string | null; code: string | null; review_result: string | null; retry_count: number; amount_cents: number }
    | undefined;
  if (!row) return { ok: false, reason: "not_found" };
  // A replay of a return that already went through: say so again, credit nothing.
  if (row.status === "canceled" && row.review_result === "returned") {
    return { ok: true, cents: await creditedCents(row.reward_id), already: true };
  }
  if (await isHouseholdFrozen(householdId)) return { ok: false, reason: "frozen" };
  if (row.status !== "failed" || (row.code != null && row.code !== "") || row.identifier === "needs_product") {
    return { ok: false, reason: "not_failed" };
  }

  // Same lookup as the dashboard check (P336): the first order id and every retry id.
  const ids = [`reward-${row.reward_id}`];
  for (let n = 1; n <= row.retry_count && n <= 5; n++) ids.push(`reward-${row.reward_id}-retry-${n}`);
  for (const externalId of ids) {
    const found = await findTremendousOrder(externalId);
    if (found.state === "found") return { ok: false, reason: "order_exists" };
    if (found.state !== "not_found") return { ok: false, reason: "check_failed" };
  }

  const claimed = await db`
    UPDATE reward_releases
    SET status = 'canceled', canceled_at = now(), review_result = 'returned'
    WHERE id = ${row.id}::uuid AND status = 'failed' AND (code IS NULL OR code = '')
      AND identifier IS DISTINCT FROM 'needs_product'
    RETURNING id
  `;
  if (!claimed[0]) {
    // Someone else moved it first (a second click, a Retry, a freeze). Only a finished return reads as done.
    const now = (await db`SELECT status, review_result FROM reward_releases WHERE id = ${row.id}::uuid`)[0] as
      | { status: string; review_result: string | null }
      | undefined;
    if (now?.status === "canceled" && now.review_result === "returned") {
      return { ok: true, cents: await creditedCents(row.reward_id), already: true };
    }
    return { ok: false, reason: "not_failed" };
  }
  // Nothing was ordered; what the family spent on the card goes back to its balance (once per reward).
  await creditBack(householdId, row.reward_id);
  const cents = await creditedCents(row.reward_id);
  try {
    const text = [
      "A parent returned a gift card that couldn't be created to the family balance. Tremendous had no order for it.",
      `Release: ${row.id}`,
      `Household: ${householdId}`,
      `Card amount: $${(row.amount_cents / 100).toFixed(2)}`,
      `Returned to balance: $${(cents / 100).toFixed(2)}`,
      `Time: ${new Date().toISOString()}`
    ].join("\n");
    for (const to of adminEmails()) await sendEmail({ to, subject: "LitLoot: failed gift card returned to balance", text });
  } catch (e) {
    console.error("return to balance alert failed", row.id, e instanceof Error ? e.message : e);
  }
  return { ok: true, cents, already: false };
}
