import { sql } from "./db";
import { sendEmail } from "./email";
import { cancelTremendousReward } from "./tremendous";

/** Shown on the parent dashboard and Add funds page when the household is frozen.
 *  Never include frozen_reason or Stripe ids: those are for admins only. */
export const FROZEN_PARENT_NOTICE =
  "Your account is paused while a payment issue is reviewed. Rewards and gift cards are on hold. Contact info@litloot.net.";

/** True when a household is frozen after a dispute or an early fraud warning. */
export async function isHouseholdFrozen(householdId: string | null | undefined) {
  if (!householdId) return false;
  const rows = await sql()`
    SELECT 1 FROM households WHERE id = ${householdId}::uuid AND frozen_at IS NOT NULL LIMIT 1
  `;
  return Boolean(rows[0]);
}

/** Frozen check by kid, for the unlock path. */
export async function isChildHouseholdFrozen(childId: string) {
  const rows = await sql()`
    SELECT 1 FROM children c
    JOIN households h ON h.id = c.household_id
    WHERE c.id = ${childId}::uuid AND h.frozen_at IS NOT NULL
    LIMIT 1
  `;
  return Boolean(rows[0]);
}

/** Household that a Stripe Checkout session credited, from the ledger load row. */
export async function householdForSession(sessionId: string | null | undefined) {
  if (!sessionId) return null;
  const rows = await sql()`
    SELECT household_id::text AS household_id FROM ledger
    WHERE stripe_session_id = ${sessionId} AND kind = 'load'
    LIMIT 1
  `;
  return (rows[0] as { household_id?: string } | undefined)?.household_id ?? null;
}

/** True when the household owes money: a refund or dispute took the balance below zero. */
export async function isHouseholdPotNegative(householdId: string) {
  const rows = await sql()`
    SELECT pot_available_cents < 0 AS negative FROM households WHERE id = ${householdId}::uuid LIMIT 1
  `;
  return Boolean((rows[0] as { negative?: boolean } | undefined)?.negative);
}

function adminEmails() {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** P277: the freeze reason a refund of spent money writes. restoreFailedRefund unfreezes only on this exact reason. */
export function refundFreezeReason(refundId: string) {
  return `Stripe refund of spent funds ${refundId}`;
}

/**
 * Freeze a household: no new rewards, no unlocks, no gift-card orders, no new
 * loads, no account deletion. Idempotent: keeps the first freeze time and reason.
 * Then tries to cancel gift cards that have not gone out or are unredeemed.
 */
export async function freezeHousehold(householdId: string, reason: string) {
  const db = sql();
  const rows = await db`
    UPDATE households
    SET frozen_at = now(), frozen_reason = ${reason.slice(0, 200)}
    WHERE id = ${householdId}::uuid AND frozen_at IS NULL
    RETURNING id
  `;
  const newlyFrozen = Boolean(rows[0]);
  if (!newlyFrozen) {
    // P277: a family that is already frozen keeps the first reason, and every later cause is added to it, so an
    // automatic unfreeze (a failed refund, restoreFailedRefund) can tell that the refund was the ONLY cause.
    const r = reason.slice(0, 200);
    await db`
      UPDATE households
      SET frozen_reason = left(COALESCE(frozen_reason, '') || '; ' || ${r}, 1000)
      WHERE id = ${householdId}::uuid AND frozen_at IS NOT NULL
        AND position(${r} in COALESCE(frozen_reason, '')) = 0
    `;
  }
  const canceled = await cancelOpenReleases(householdId);
  if (newlyFrozen) {
    for (const to of adminEmails()) {
      try {
        await sendEmail({
          to,
          subject: "LitLoot: household frozen",
          text: `A household was frozen: ${reason}\nHousehold ${householdId}\nGift cards canceled: ${canceled.canceled}, could not cancel: ${canceled.kept}.`
        });
      } catch (e) {
        console.error("freeze email failed", e);
      }
    }
  }
  return { newlyFrozen, ...canceled };
}

/**
 * P192: freezeHousehold's cancel pass skips a card that is mid-order ('ordering'). Whoever finishes
 * that order calls this afterwards: if the household is frozen by then, the same cancel pass runs
 * again and now sees the card in its final state (pending with a link, failed, or held). Tremendous
 * refuses to cancel a redeemed card, so a redeemed card is kept. The status-guarded updates and the
 * once-per-reward credit in creditBack mean a second pass never refunds twice. Never throws.
 */
export async function cancelIfFrozen(householdId: string | null | undefined) {
  if (!householdId) return null;
  try {
    if (!(await isHouseholdFrozen(householdId))) return null;
    return await cancelOpenReleases(householdId);
  } catch (e) {
    console.error("cancel after freeze failed", householdId, e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Cancel a frozen household's gift cards where possible.
 * - Not ordered yet (awaiting_funds): marked canceled, nothing to call.
 * - Ordered (pending, sent, failed with an order, unmatched): ask Tremendous to cancel
 *   by external_id. Tremendous refuses redeemed rewards; those stay as they are
 *   and are counted as kept.
 * - sent (marked "Reward used") is treated like pending: marking a card used
 *   proves nothing about redemption, so Tremendous is asked too (P101).
 * - ordering (in flight) is left alone here; P192: the order path calls cancelIfFrozen when it ends.
 */
export async function cancelOpenReleases(householdId: string) {
  const db = sql();
  const rows = (await db`
    SELECT rr.id::text AS id, rr.reward_id::text AS reward_id, rr.status,
           COALESCE(rr.retry_count, 0)::int AS retry_count
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${householdId}::uuid
      AND rr.status IN ('awaiting_funds', 'held', 'pending', 'failed', 'unmatched', 'sent')
  `) as { id: string; reward_id: string; status: string; retry_count: number }[];
  let canceled = 0;
  let kept = 0;
  for (const row of rows) {
    if (row.status === "awaiting_funds" || row.status === "held") {
      // Never ordered from Tremendous, so nothing to call.
      const done = await db`
        UPDATE reward_releases SET status = 'canceled', canceled_at = now()
        WHERE id = ${row.id}::uuid AND status = ${row.status}
        RETURNING id
      `;
      if (done[0]) {
        await creditBack(householdId, row.reward_id);
        canceled += 1;
      }
      continue;
    }
    const ids = [`reward-${row.reward_id}`];
    for (let n = 1; n <= row.retry_count && n <= 5; n++) ids.push(`reward-${row.reward_id}-retry-${n}`);
    let result: "canceled" | "not_found" | "refused" = "not_found";
    for (const externalId of ids) {
      const r = await cancelTremendousReward(externalId);
      if (r === "canceled") { result = "canceled"; break; }
      if (r === "refused") result = "refused";
    }
    if (result === "canceled" || (result === "not_found" && row.status === "failed")) {
      const done = await db`
        UPDATE reward_releases SET status = 'canceled', canceled_at = now(), code = NULL
        WHERE id = ${row.id}::uuid AND status = ${row.status}
        RETURNING id
      `;
      if (done[0]) {
        await creditBack(householdId, row.reward_id);
        canceled += 1;
      }
    } else {
      kept += 1;
    }
  }
  return { canceled, kept };
}

/**
 * A canceled gift card is not paid out, so what the household spent on it goes
 * back to the pot (which may still be negative after a dispute). Once per reward.
 * The note never contains a Stripe session id, so reverseStripeCredit does not
 * count it as an earlier reversal.
 */
export async function creditBack(householdId: string, rewardId: string) {
  const db = sql();
  await db`
    WITH spent AS (
      -- P279: net of shortfall covers already given back after a failed order. Each failed order (Tremendous
      -- down) writes a 'Cover shortfall' spend and an equal 'Refund shortfall after order failure' credit;
      -- counting only the spends credited every failed attempt a second time when the card was canceled.
      SELECT (COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'spend'), 0)
              - COALESCE(SUM(amount_cents) FILTER (WHERE kind = 'adjust' AND note = 'Refund shortfall after order failure'), 0))::int AS cents
      FROM ledger
      WHERE reward_id = ${rewardId}::uuid
    ),
    ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
      SELECT ${householdId}::uuid, 'adjust', spent.cents, ${rewardId}::uuid, 'Gift card canceled after freeze (credit)'
      FROM spent
      WHERE spent.cents > 0
        AND NOT EXISTS (
          SELECT 1 FROM ledger
          WHERE reward_id = ${rewardId}::uuid AND note = 'Gift card canceled after freeze (credit)'
        )
      -- P358: with the ledger_cancel_credit_once index, a second credit started at the same moment is a conflict and is
      -- skipped here (so the pot is not raised twice). Without the index this clause never fires (today's behavior).
      ON CONFLICT DO NOTHING
      RETURNING amount_cents
    )
    UPDATE households
    SET pot_available_cents = pot_available_cents + ins.amount_cents
    FROM ins
    WHERE households.id = ${householdId}::uuid
  `;
  await db`UPDATE rewards SET shortfall_cents = 0 WHERE id = ${rewardId}::uuid`;
}
