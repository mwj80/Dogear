// P552: dashboard types and helpers, moved as-is from page.tsx so the dashboard sections can live in their own files.
import { failedCardChoices } from "@/lib/failed-card-choice";
import { moneyText } from "@/lib/book-pricing";

export type DashKid = { id: string; display_name: string; daily_goal_pages: number; username?: string | null };

export type DashReward = {
  id: string;
  face_value: string;
  reward_type: string;
  status: string;
  cost_cents: number;
  shortfall_cents: number;
  display_name: string;
  title: string | null;
  child_id: string;
  criteria_type: string;
  scope: string;
  pages: number | null;
  days: number | null;
  mode: string | null;
  unlocked_at: string | null;
};

export type DashProgress = {
  child_id: string;
  book_id: string;
  title: string;
  max_location: number;
  total_locations: number;
  updated_at: string;
};

export type DashLogRow = { child_id: string; day: string; pages: number };

export type DashClassRow = {
  child_id: string;
  class_id: string;
  class_name: string;
  title: string;
  book_id: string;
  book_title: string;
  criteria_type: string;
  pages: number | null;
  due_date: string | null;
  max_location: number;
  total_locations: number;
};

export type DashEnrolledClass = { child_id: string; class_id: string; class_name: string };

export type DashRecentUnlock = { id: string; face_value: string; reward_type?: string | null; display_name: string; unlocked_at: string; cost_cents: number; has_release: boolean };

export type DashUsedReward = { id: string; face_value: string; reward_type?: string | null; display_name: string; unlocked_at: string; used_at: string | null; code: string | null };

export type DashRelease = {
  id: string;
  display_name: string;
  provider: string;
  identifier: string;
  face_value: string;
  status: string;
  code: string | null;
  held_until?: string | null;
  reward_type?: string;
  has_product?: boolean;
  cost_cents?: number;
  shortfall_cents?: number;
  amount_cents?: number;
  spent_cents?: number | null;
  adjusted_cents?: number | null;
  gift_multiplier?: string | number | null;
  return_cents?: number | null;
};

// P180: the cards a parent may pick for a reward that unlocked without one (same price as charged).
export function cardChoicesFor(release: {
  status: string;
  identifier: string;
  reward_type?: string;
  has_product?: boolean;
  cost_cents?: number;
  shortfall_cents?: number;
  amount_cents?: number;
  spent_cents?: number | null;
  adjusted_cents?: number | null;
  gift_multiplier?: string | number | null;
}) {
  if (release.status !== "failed" || release.identifier !== "needs_product" || release.spent_cents == null) return [];
  return failedCardChoices({
    rewardType: release.reward_type ?? "",
    hasProduct: !!release.has_product,
    costCents: Number(release.cost_cents ?? 0),
    spentCents: Number(release.spent_cents ?? 0),
    adjustedCents: Number(release.adjusted_cents ?? 0),
    shortfallCents: Number(release.shortfall_cents ?? 0),
    amountCents: Number(release.amount_cents ?? 0),
    giftMultiplier: Number(release.gift_multiplier ?? 1)
  });
}

export const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

export function money(cents: number) {
  return moneyText(cents);
}

// P438: matches the CopyCode button labels (a link starts with http:// or https://). Only releases that show the button count.
export function copyHelpText(releases: { code?: string | null; status: string }[]) {
  const shown = releases.filter((r) => r.code && !["held", "ordering", "awaiting_funds", "failed"].includes(r.status));
  const links = shown.some((r) => /^https?:\/\//i.test(String(r.code)));
  const codes = shown.some((r) => !/^https?:\/\//i.test(String(r.code)));
  if (links && !codes) return "Copy Link copies the link. Open opens the loot page.";
  if (codes && !links) return "Copy Code copies the code.";
  return "Copy Link copies the link and Copy Code copies the code. Open opens the loot page when there is a link.";
}

// P469 (Matt, Dec 14): friendly reward status labels instead of the raw status words.
export function rewardStatusLabel(status: string) {
  if (status === "active") return "Waiting";
  if (status === "unlocked") return "Unlocked";
  const words = String(status ?? "").replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}
