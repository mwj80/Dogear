"use server";

import { sql } from "@/lib/db";
import { createTremendousLink } from "@/lib/tremendous";
import { revalidatePath } from "next/cache";

export async function retryRelease(releaseId: string) {
  const db = sql();
  const rows = await db`
    SELECT rr.id, rr.reward_id, r.criteria_json, r.cost_cents, r.face_value
    FROM reward_releases rr
    JOIN rewards r ON r.id = rr.reward_id
    WHERE rr.id = ${releaseId}::uuid AND rr.status = 'failed'
    LIMIT 1
  `;
  const row = rows[0] as
    | { id: string; reward_id: string; criteria_json: unknown; cost_cents: number; face_value: string }
    | undefined;
  if (!row) return;

  const json = typeof row.criteria_json === "string"
    ? JSON.parse(row.criteria_json || "{}")
    : (row.criteria_json as Record<string, unknown>) || {};
  const productId = json.tremendous_product_id as string | undefined;
  const amount = Number(json.tremendous_amount || 0) || Math.max(1, Number(row.cost_cents || 0) / 100 || 5);
  if (!productId) return;

  const link = await createTremendousLink({
    amount,
    productId,
    recipientName: "LitLoot Kid",
    recipientEmail: "rewards@litloot.invalid",
    externalId: `reward-${row.reward_id}-retry-${Date.now()}`
  });

  if (link) {
    await db`
      UPDATE reward_releases
      SET status = 'pending', code = ${link}
      WHERE id = ${releaseId}::uuid
    `;
  } else {
    console.error("Retry failed for release", releaseId);
  }
  revalidatePath("/parent");
}
