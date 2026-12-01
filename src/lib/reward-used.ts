import { sql } from "./db";

/** Parent or kid marks an unlocked reward used. Archives it on both sides. */
export async function markRewardUsed(rewardId: string, scope: { householdId?: string; childId?: string }) {
  const db = sql();
  const rows = scope.childId
    ? await db`
        UPDATE rewards
        SET used_at = now(), kid_hidden_at = now()
        WHERE id = ${rewardId}::uuid
          AND child_id = ${scope.childId}::uuid
          AND status = 'unlocked'
        RETURNING id
      `
    : await db`
        UPDATE rewards
        SET used_at = now(), kid_hidden_at = now()
        WHERE id = ${rewardId}::uuid
          AND household_id = ${scope.householdId}::uuid
          AND status = 'unlocked'
        RETURNING id
      `;
  if (!rows[0]) return;
  await db`
    UPDATE reward_releases
    SET status = 'sent', sent_at = now()
    WHERE reward_id = ${rewardId}::uuid
      AND status = 'pending'
  `;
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
