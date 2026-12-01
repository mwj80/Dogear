"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { createTremendousLink } from "@/lib/tremendous";
import { ensureHousehold } from "@/lib/ensure-household";
import { revalidatePath } from "next/cache";

export async function retryRelease(releaseId: string) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const user = await currentUser();
  const email = user?.primaryEmailAddress?.emailAddress ?? `${userId}@users.invalid`;
  const household = await ensureHousehold({ clerkUserId: userId, email });

  const db = sql();
  const claimed = await db`
    UPDATE reward_releases rr
    SET status = 'ordering',
        retry_count = COALESCE(rr.retry_count, 0) + 1
    FROM rewards r
    JOIN children c ON c.id = r.child_id
    WHERE rr.id = ${releaseId}::uuid
      AND rr.status = 'failed'
      AND rr.reward_id = r.id
      AND c.household_id = ${household.household_id}::uuid
    RETURNING rr.id, rr.reward_id, rr.retry_count, r.criteria_json, r.cost_cents, r.face_value
  `;
  const row = claimed[0] as
    | { id: string; reward_id: string; retry_count: number; criteria_json: unknown; cost_cents: number; face_value: string }
    | undefined;
  if (!row) return;

  const json = typeof row.criteria_json === "string"
    ? JSON.parse(row.criteria_json || "{}")
    : (row.criteria_json as Record<string, unknown>) || {};
  const productId = json.tremendous_product_id as string | undefined;
  const amount = Number(json.tremendous_amount || 0) || Math.max(1, Number(row.cost_cents || 0) / 100 || 5);
  if (!productId) {
    await db`UPDATE reward_releases SET status = 'failed' WHERE id = ${releaseId}::uuid`;
    return;
  }

  let link: string | null = null;
  try {
    link = await createTremendousLink({
      amount,
      productId,
      recipientName: "LitLoot Kid",
      recipientEmail: "rewards@litloot.invalid",
      externalId: `reward-${row.reward_id}-retry-${row.retry_count}`
    });
  } catch (e) {
    console.error("Retry threw for release", releaseId, e);
    await db`UPDATE reward_releases SET status = 'failed' WHERE id = ${releaseId}::uuid`;
    revalidatePath("/parent");
    return;
  }

  if (link) {
    await db`
      UPDATE reward_releases
      SET status = 'pending', code = ${link}
      WHERE id = ${releaseId}::uuid
    `;
  } else {
    console.error("Retry failed for release", releaseId);
    await db`UPDATE reward_releases SET status = 'failed' WHERE id = ${releaseId}::uuid`;
  }
  revalidatePath("/parent");
}
