import { sql } from "./db";
import { getTremendousOrderLink } from "./tremendous";
import { cancelIfFrozen } from "./fraud";

/** Recover stuck gift-card releases for one household by looking up existing
 *  Tremendous orders. Never POST /orders. Caps the batch so a dashboard load
 *  cannot hammer the API. */
export async function reconcileHouseholdReleases(householdId: string) {
  const db = sql();
  const rows = await db`
    SELECT rr.id::text AS id,
           rr.reward_id::text AS reward_id,
           rr.status,
           rr.identifier,
           COALESCE(rr.retry_count, 0)::int AS retry_count
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${householdId}::uuid
      AND (
        rr.status = 'ordering'
        OR (
          rr.status = 'failed'
          AND rr.code IS NULL
          AND (rr.identifier IS NULL OR rr.identifier NOT IN ('needs_product', 'needs_email'))
        )
      )
    ORDER BY rr.created_at DESC
    LIMIT 20
  `;
  for (const row of rows as {
    id: string;
    reward_id: string;
    status: string;
    identifier: string | null;
    retry_count: number;
  }[]) {
    try {
      const ids = [`reward-${row.reward_id}`];
      if (row.retry_count >= 1) {
        for (let n = 1; n <= row.retry_count && n <= 5; n++) {
          ids.push(`reward-${row.reward_id}-retry-${n}`);
        }
      }
      let link: string | null = null;
      for (const externalId of ids) {
        link = await getTremendousOrderLink(externalId);
        if (link) break;
      }
      if (!link) continue;
      const linked = await db`
        UPDATE reward_releases
        SET status = 'pending', code = ${link}
        WHERE id = ${row.id}::uuid
          AND status IN ('ordering', 'failed')
          AND code IS NULL
        RETURNING id
      `;
      // P192: a card stuck in 'ordering' during a freeze is now pending; cancel it like the freeze would.
      if (linked[0]) await cancelIfFrozen(householdId);
    } catch (err) {
      console.error(
        "reconcile release failed",
        row.id,
        err instanceof Error ? err.message : err
      );
    }
  }
}
