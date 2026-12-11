"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { assertKidAccess } from "@/lib/kid-auth";
import { isUuid } from "@/lib/ids";
import { hideRewardForKid, unhideRewardForKid } from "@/lib/reward-used";

async function check(childId: string, rewardId: string) {
  await assertKidAccess(childId);
  return isUuid(rewardId);
}

export async function hideReward(childId: string, rewardId: string) {
  if (!(await check(childId, rewardId))) return;
  // P340: the kid's "Reward used" only hides the card from the kid's own list. The gift card, money and the
  // parent's view are not touched (it used to mark the card 'sent', which also blocked the parent's account delete).
  await hideRewardForKid(rewardId, childId);
  revalidatePath(`/kid/${childId}`);
  redirect(`/kid/${childId}?updated=${Date.now()}`);
}

export async function unhideReward(childId: string, rewardId: string) {
  if (!(await check(childId, rewardId))) return;
  // P340: only shows the card again for the kid; a card the parent marked used stays used.
  await unhideRewardForKid(rewardId, childId);
  revalidatePath(`/kid/${childId}`);
  redirect(`/kid/${childId}?updated=${Date.now()}`);
}
