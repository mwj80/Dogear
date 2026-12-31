// The reader's default screens-per-location is 3.2. Copy rounds that to about 3.
// Do not show 3.2, and do not multiply any displayed number by it.
export const GOAL_PAGES_NOTE =
  "Goal pages are bigger than e-reader pages: 1 goal page ≈ 3 pages in the reader.";

export function pagesText(n: number) {
  return n === 1 ? "1 page" : `${n} pages`;
}

/** P392: "1 kid", "2 kids", "0 assignments". Only a count of exactly 1 changes; any other value prints as it did
 *  before (so "1 pages" and "1 days" no longer show). */
export function countText(n: number | string | null | undefined, one: string, many = one + "s") {
  return Number(n) === 1 ? `1 ${one}` : `${n} ${many}`;
}

export const MAX_GOAL_PAGES = 5000;

// P92: paid rewards (cost > 0) need a real goal. Free/custom rewards are unchanged.
export const PAID_MIN_GOAL_PAGES = 20;

/** P170: the only goal values the reward form and editor offer. Anything else is refused. */
export const REWARD_GOALS = ["reach", "read", "finish", "streak"] as const;
export type RewardGoal = (typeof REWARD_GOALS)[number];
export function isRewardGoal(goal: string): goal is RewardGoal {
  return (REWARD_GOALS as readonly string[]).includes(goal);
}


/** P152: a parent's daily reading goal for a kid (pages a day). Separate from MAX_GOAL_PAGES,
 *  which is the cap on a reward's page goal. */
export const MIN_DAILY_GOAL_PAGES = 1;
export const MAX_DAILY_GOAL_PAGES = 200;
export const DEFAULT_DAILY_GOAL_PAGES = 5;

/** The daily goal used for display and "goal met" (a stored value above 200 is shown as 200;
 *  missing or invalid values fall back to 5). The stored number is left alone until a parent saves. */
export function dailyGoalPages(raw: unknown) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < MIN_DAILY_GOAL_PAGES) return DEFAULT_DAILY_GOAL_PAGES;
  return Math.min(MAX_DAILY_GOAL_PAGES, Math.floor(n));
}

/** P593: display only. The page count under a "Last 14 days" bar; 1,000 or more is shortened ("1k", "1.2k") so it fits on a narrow phone. */
export function chartCount(pages: number): string {
  const n = Math.max(0, Math.floor(Number(pages) || 0));
  if (n < 1000) return String(n);
  const k = Math.floor(n / 100) / 10;
  return (Number.isInteger(k) ? String(k) : k.toFixed(1)) + "k";
}
