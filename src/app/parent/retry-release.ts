"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { createTremendousLink, getTremendousOrderLink } from "@/lib/tremendous";
import { recipientForChild } from "@/lib/check-unlocks";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { revalidatePath } from "next/cache";
import { isHouseholdFrozen } from "@/lib/fraud";

export async function retryRelease(releaseId: string) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  if (await isHouseholdFrozen(household.household_id)) return;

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
    await db`UPDATE reward_releases SET status = 'failed', identifier = 'needs_product' WHERE id = ${releaseId}::uuid`;
    revalidatePath("/parent");
    return;
  }
  const childRow = await db`SELECT child_id FROM reward_releases WHERE id = ${releaseId}::uuid LIMIT 1`;
  const childId = String((childRow[0] as { child_id?: string } | undefined)?.child_id || "");
  const recipient = childId ? await recipientForChild(childId) : { name: "", email: "" };
  if (!recipient.email || recipient.email.toLowerCase().endsWith(".invalid")) {
    await db`UPDATE reward_releases SET status = 'failed', identifier = 'needs_email' WHERE id = ${releaseId}::uuid`;
    revalidatePath("/parent");
    return;
  }

  const externalId = `reward-${row.reward_id}`;
  let link: string | null = await getTremendousOrderLink(externalId);
  if (!link) {
    try {
      link = await createTremendousLink({
        amount,
        productId,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        externalId
      });
    } catch (e) {
    console.error("Retry threw for release", releaseId, e);
    await db`UPDATE reward_releases SET status = 'failed' WHERE id = ${releaseId}::uuid`;
    revalidatePath("/parent");
    return;
    }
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
