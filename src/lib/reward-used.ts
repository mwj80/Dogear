import { sql } from "./db";

/** P191: shown to the parent when Reward used is refused because the household is frozen. */
export const REWARD_USED_FROZEN_MESSAGE =
  "Your account is paused while a payment issue is reviewed, so rewards can't be marked used right now.";

/** Parent or kid marks an unlocked reward used. Archives it on both sides.
 *  P191: refused while the household is frozen (nothing is written); returns "frozen" then. */
export async function markRewardUsed(
  rewardId: string,
  scope: { householdId?: string; childId?: string }
): Promise<"used" | "frozen" | "none"> {
  const db = sql();
  const rows = scope.childId
    ? await db`
        UPDATE rewards
        SET used_at = now(), kid_hidden_at = now()
        WHERE id = ${rewardId}::uuid
          AND child_id = ${scope.childId}::uuid
          AND status = 'unlocked'
          AND NOT EXISTS (SELECT 1 FROM households fh WHERE fh.id = rewards.household_id AND fh.frozen_at IS NOT NULL)
        RETURNING id
      `
    : await db`
        UPDATE rewards
        SET used_at = now(), kid_hidden_at = now()
        WHERE id = ${rewardId}::uuid
          AND household_id = ${scope.householdId}::uuid
          AND status = 'unlocked'
          AND NOT EXISTS (SELECT 1 FROM households fh WHERE fh.id = rewards.household_id AND fh.frozen_at IS NOT NULL)
        RETURNING id
      `;
  if (!rows[0]) {
    const frozen = await db`
      SELECT 1 FROM rewards r JOIN households h ON h.id = r.household_id
      WHERE r.id = ${rewardId}::uuid AND h.frozen_at IS NOT NULL
      LIMIT 1
    `;
    return frozen[0] ? "frozen" : "none";
  }
  // Same rule for the gift card: never flip it to 'sent' once the household is frozen.
  await db`
    UPDATE reward_releases
    SET status = 'sent', sent_at = now()
    WHERE reward_id = ${rewardId}::uuid
      AND status = 'pending'
      AND NOT EXISTS (
        SELECT 1 FROM rewards r JOIN households h ON h.id = r.household_id
        WHERE r.id = ${rewardId}::uuid AND h.frozen_at IS NOT NULL
      )
  `;
  return "used";
}

/** Restore a reward on both sides. A sent release goes back to pending. */
export async function restoreReward(rewardId: string, scope: { householdId?: string; childId?: string }) {
  const db = sql();
  const rows = scope.childId
    ? await db`
        UPDATE rewards
        SET used_at = NULL, kid_hidden_at = NULL
        WHERE id = ${rewardId}::uuid
          AND child_id = ${scope.childId}::uuid
          AND status = 'unlocked'
        RETURNING id
      `
    : await db`
        UPDATE rewards
        SET used_at = NULL, kid_hidden_at = NULL
        WHERE id = ${rewardId}::uuid
          AND household_id = ${scope.householdId}::uuid
          AND status = 'unlocked'
        RETURNING id
      `;
  if (!rows[0]) return;
  await db`
    UPDATE reward_releases
    SET status = 'pending', sent_at = NULL
    WHERE reward_id = ${rewardId}::uuid
      AND status = 'sent'
  `;
}

/** P340: a kid's "Reward used" only hides the card from the kid's own list (rewards.kid_hidden_at, an existing
 *  column). It never touches used_at, the gift card release (no 'sent'), money, the parent's view or the parent's
 *  account delete. Hiding has no money effect, so it is allowed while the family is paused. */
export async function hideRewardForKid(rewardId: string, childId: string): Promise<boolean> {
  const rows = await sql()`
    UPDATE rewards
    SET kid_hidden_at = COALESCE(kid_hidden_at, now())
    WHERE id = ${rewardId}::uuid
      AND child_id = ${childId}::uuid
      AND status = 'unlocked'
    RETURNING id
  `;
  return Boolean(rows[0]);
}

/** P340: the kid's "Show again" only brings the card back into the kid's own list. A card the parent marked used
 *  stays used (and its gift card stays 'sent'). */
export async function unhideRewardForKid(rewardId: string, childId: string): Promise<boolean> {
  const rows = await sql()`
    UPDATE rewards
    SET kid_hidden_at = NULL
    WHERE id = ${rewardId}::uuid
      AND child_id = ${childId}::uuid
      AND status = 'unlocked'
    RETURNING id
  `;
  return Boolean(rows[0]);
}
