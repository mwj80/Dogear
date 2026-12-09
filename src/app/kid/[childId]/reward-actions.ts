"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { assertKidAccess } from "@/lib/kid-auth";
import { isUuid } from "@/lib/ids";
import { markRewardUsed, restoreReward } from "@/lib/reward-used";

async function check(childId: string, rewardId: string) {
  await assertKidAccess(childId);
  return isUuid(rewardId);
}

export async function hideReward(childId: string, rewardId: string) {
  if (!(await check(childId, rewardId))) return;
  const used = await markRewardUsed(rewardId, { childId });
  // P191: refused while the family account is paused; nothing was written.
  if (used === "frozen") redirect(`/kid/${childId}?used=paused`);
  revalidatePath("/parent");
  revalidatePath(`/parent/kid/${childId}`);
  revalidatePath(`/kid/${childId}`);
  redirect(`/kid/${childId}?updated=${Date.now()}`);
}

export async function unhideReward(childId: string, rewardId: string) {
  if (!(await check(childId, rewardId))) return;
  await restoreReward(rewardId, { childId });
  revalidatePath("/parent");
  revalidatePath(`/parent/kid/${childId}`);
  revalidatePath(`/kid/${childId}`);
  redirect(`/kid/${childId}?updated=${Date.now()}`);
}
