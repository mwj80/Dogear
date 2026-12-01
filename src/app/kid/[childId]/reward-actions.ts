"use server";

import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { assertKidAccess } from "@/lib/kid-auth";
import { isUuid } from "@/lib/ids";

async function check(childId: string, rewardId: string) {
  await assertKidAccess(childId);
  if (!isUuid(rewardId)) return false;
  return true;
}

export async function hideReward(childId: string, rewardId: string) {
  if (!(await check(childId, rewardId))) return;
  const db = sql();
  await db`
    UPDATE rewards
    SET kid_hidden_at = now()
    WHERE id = ${rewardId}::uuid
      AND child_id = ${childId}::uuid
      AND status = 'unlocked'
      AND kid_hidden_at IS NULL
  `;
  revalidatePath(`/kid/${childId}`);
}

export async function unhideReward(childId: string, rewardId: string) {
  if (!(await check(childId, rewardId))) return;
  const db = sql();
  await db`
    UPDATE rewards
    SET kid_hidden_at = NULL
    WHERE id = ${rewardId}::uuid
      AND child_id = ${childId}::uuid
  `;
  revalidatePath(`/kid/${childId}`);
}
