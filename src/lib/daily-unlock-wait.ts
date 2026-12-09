import { PAID_REWARD_TYPES, REWARD_LIMITS } from "./payout-rules";
import { etDay, etDayOf } from "./today";

/**
 * P198: display only. A kid can unlock REWARD_LIMITS.maxPaidUnlocksPerKidPerDay paid rewards per New York
 * day (the check lives in check-unlocks.ts spendAndUnlock and is not changed here). A paid reward whose
 * goal is reached but that is still active while the kid already has that many paid unlocks today is
 * waiting for the next New York day. Nothing is counted or unlocked here; this only picks the message.
 */
type RewardLike = { status: string; cost_cents?: number | string | null; reward_type?: string | null; unlocked_at?: string | null };

export function isPaidRewardRow(r: Pick<RewardLike, "cost_cents" | "reward_type">) {
  return Number(r.cost_cents ?? 0) > 0 || (PAID_REWARD_TYPES as readonly string[]).includes(String(r.reward_type ?? ""));
}

/** Paid rewards this kid unlocked today (New York day), from the kid's own reward rows. */
export function paidUnlocksToday(rewards: RewardLike[], today = etDay()) {
  return rewards.filter((r) => r.unlocked_at && etDayOf(r.unlocked_at) === today && isPaidRewardRow(r)).length;
}

export function waitingOnDailyLimit(reward: RewardLike, goalMet: boolean, paidToday: number) {
  return reward.status === "active" && goalMet && isPaidRewardRow(reward) && paidToday >= REWARD_LIMITS.maxPaidUnlocksPerKidPerDay;
}

const N = REWARD_LIMITS.maxPaidUnlocksPerKidPerDay;
export const KID_DAILY_LIMIT_MESSAGE = `This reward is waiting. You already unlocked ${N} paid rewards today, so it can unlock on the next New York day.`;
export function parentDailyLimitMessage(kidName: string) {
  const name = String(kidName ?? "").trim() || "This kid";
  return `${name} already unlocked ${N} paid rewards today, so this reward is waiting. It can unlock on the next New York day.`;
}
