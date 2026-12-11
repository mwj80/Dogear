import { sql } from "./db";
import { findTremendousOrder } from "./tremendous";
import { cancelIfFrozen } from "./fraud";
import { sendEmail } from "./email";
import { sendCardReadyEmail } from "./card-ready-email";

/** P336: a card left in 'ordering' this long after its order attempt was stamped (ordered_at) is stuck: the process
 *  died during or after the Tremendous call. */
const STUCK_ORDERING_MINUTES = 10;

function adminEmails() {
  return (process.env.ADMIN_EMAILS || "").split(",").map((e) => e.trim()).filter(Boolean);
}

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
           COALESCE(rr.retry_count, 0)::int AS retry_count,
           (rr.status = 'ordering' AND rr.ordered_at IS NOT NULL
             AND rr.ordered_at < now() - make_interval(mins => ${STUCK_ORDERING_MINUTES})) AS stuck,
           COALESCE(rr.amount_cents, 0)::int AS amount_cents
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
    stuck: boolean;
    amount_cents: number;
  }[]) {
    try {
      const ids = [`reward-${row.reward_id}`];
      if (row.retry_count >= 1) {
        for (let n = 1; n <= row.retry_count && n <= 5; n++) {
          ids.push(`reward-${row.reward_id}-retry-${n}`);
        }
      }
      let link: string | null = null;
      // P336: true only when Tremendous answered "no such order" for every id (never on a timeout or server error).
      let noOrder = true;
      for (const externalId of ids) {
        const found = await findTremendousOrder(externalId);
        if (found.state === "found") { link = found.link; break; }
        if (found.state !== "not_found") noOrder = false;
      }
      if (!link) {
        // P336: stuck in 'ordering' for over STUCK_ORDERING_MINUTES and Tremendous has no order: the attempt died
        // before an order was made. Mark it failed (the parent gets Retry; a retry orders under the same external id,
        // so it can never make two cards) and tell the admins once (only the row that flips sends the email).
        if (row.status === "ordering" && row.stuck && noOrder) {
          const flipped = await db`
            UPDATE reward_releases
            SET status = 'failed'
            WHERE id = ${row.id}::uuid AND status = 'ordering' AND code IS NULL
              AND ordered_at < now() - make_interval(mins => ${STUCK_ORDERING_MINUTES})
            RETURNING id
          `;
          if (flipped[0]) {
            console.error("stuck ordering card marked failed", row.id);
            try {
              const text = [
                `A gift card was stuck in "creating" for more than ${STUCK_ORDERING_MINUTES} minutes and Tremendous has no order for it, so it was marked failed. The parent now sees Retry on the dashboard.`,
                `Release: ${row.id}`,
                `Household: ${householdId}`,
                `Amount: $${(row.amount_cents / 100).toFixed(2)}`,
                `Time: ${new Date().toISOString()}`
              ].join("\n");
              for (const to of adminEmails()) await sendEmail({ to, subject: "LitLoot: stuck gift card marked failed", text });
            } catch (e) {
              console.error("stuck ordering alert failed", row.id, e instanceof Error ? e.message : e);
            }
          }
        }
        continue;
      }
      const linked = await db`
        UPDATE reward_releases
        SET status = 'pending', code = ${link}
        WHERE id = ${row.id}::uuid
          AND status IN ('ordering', 'failed')
          AND code IS NULL
        RETURNING id
      `;
      // P192: a card stuck in 'ordering' during a freeze is now pending; cancel it like the freeze would.
      if (linked[0]) {
        await cancelIfFrozen(householdId);
        // P338: tell the parent the card is ready (once per card; nothing if the freeze just cancelled it).
        await sendCardReadyEmail(row.id);
      }
    } catch (err) {
      console.error(
        "reconcile release failed",
        row.id,
        err instanceof Error ? err.message : err
      );
    }
  }
}
