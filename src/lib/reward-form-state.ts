/**
 * P99: when a "Set a reward" save fails, the server sends the parent back to the form with the
 * message and the choices they made, so nothing has to be typed again. Only form choices travel
 * (kid and book ids, goal type, numbers, gift card id, a custom reward's wording): no money,
 * progress, names or personal data. Everything read back is validated before it is used.
 */
import { isUuid } from "@/lib/ids";
import { clip } from "@/lib/form-text";
import { CURATED_REWARDS } from "@/lib/curated-rewards";
import { MAX_GOAL_PAGES } from "@/lib/goal-pages";

export type RewardFormValues = {
  kid: string;
  scope: "book" | "any";
  book: string;
  goal: "reach" | "read" | "finish" | "streak";
  pages: string;
  days: string;
  gift: string;
  face: string;
};

const GOALS = ["reach", "read", "finish", "streak"] as const;
const digits = (v: unknown, max: number) => {
  const s = String(v ?? "").trim();
  return /^\d{1,6}$/.test(s) && Number(s) <= max ? String(Number(s)) : "";
};

/** The redirect that returns a failed save to the form: message first, then the choices, then a nonce. */
export function rewardFormErrorUrl(message: string, v: Partial<Record<keyof RewardFormValues, unknown>>, nonce = Date.now()) {
  const q = new URLSearchParams();
  q.set("error", message);
  q.set("src", "new");
  const put = (k: string, val: unknown) => {
    const s = String(val ?? "").trim();
    if (s) q.set(k, clip(s, 60));
  };
  put("kid", v.kid);
  put("scope", v.scope);
  put("book", v.book);
  put("goal", v.goal);
  put("pages", v.pages);
  put("days", v.days);
  put("gift", v.gift);
  if (String(v.gift ?? "") === "custom") put("face", v.face);
  q.set("n", String(nonce));
  return `/parent/reward/new?${q.toString()}`;
}

type Params = Record<string, string | string[] | undefined>;
const one = (p: Params, k: string) => {
  const v = p[k];
  return Array.isArray(v) ? v[0] : v;
};

/** Validated defaults from the redirect's query string. Anything odd is dropped (the form then uses its normal default). */
export function parseRewardFormDefaults(p: Params): Partial<RewardFormValues> {
  const out: Partial<RewardFormValues> = {};
  const kid = String(one(p, "kid") ?? "");
  if (isUuid(kid)) out.kid = kid;
  const scope = String(one(p, "scope") ?? "");
  if (scope === "book" || scope === "any") out.scope = scope;
  const book = String(one(p, "book") ?? "");
  if (isUuid(book)) out.book = book;
  const goal = String(one(p, "goal") ?? "");
  if ((GOALS as readonly string[]).includes(goal)) out.goal = goal as RewardFormValues["goal"];
  const pages = digits(one(p, "pages"), MAX_GOAL_PAGES);
  if (pages) out.pages = pages;
  const days = digits(one(p, "days"), 3650);
  if (days) out.days = days;
  const gift = String(one(p, "gift") ?? "");
  if (CURATED_REWARDS.some((r) => r.id === gift)) out.gift = gift;
  const face = clip(String(one(p, "face") ?? "").replace(/[\u0000-\u001f]/g, ""), 60);
  if (face && out.gift === "custom") out.face = face;
  return out;
}

/** P179: the edit form's values, sent back with a failed "Save changes" so the parent stays on that
 *  reward's editor. Same rules as the create form: only form choices travel, all validated on read. */
export type RewardEditValues = { goal: RewardFormValues["goal"]; pages: string; days: string; gift: string; face: string };

export function rewardEditErrorUrl(message: string, rewardId: string, v: Partial<Record<keyof RewardEditValues, unknown>>, nonce = Date.now()) {
  const q = new URLSearchParams();
  q.set("error", message);
  q.set("src", "edit");
  q.set("edit", rewardId);
  const put = (k: string, val: unknown) => {
    const s = String(val ?? "").trim();
    if (s) q.set(k, clip(s, 60));
  };
  put("goal", v.goal);
  put("pages", v.pages);
  put("days", v.days);
  put("gift", v.gift);
  put("face", v.face);
  q.set("n", String(nonce));
  return `/parent/reward/new?${q.toString()}#reward-${rewardId}`;
}

/** Validated edit defaults from the redirect's query string, or null when it is not an edit error. */
export function parseRewardEditDefaults(p: Params): { rewardId: string; values: Partial<RewardEditValues> } | null {
  if (one(p, "src") !== "edit") return null;
  const rewardId = String(one(p, "edit") ?? "");
  if (!isUuid(rewardId)) return null;
  const values: Partial<RewardEditValues> = {};
  const goal = String(one(p, "goal") ?? "");
  if ((GOALS as readonly string[]).includes(goal)) values.goal = goal as RewardEditValues["goal"];
  const pages = digits(one(p, "pages"), MAX_GOAL_PAGES);
  if (pages) values.pages = pages;
  const days = digits(one(p, "days"), 3650);
  if (days) values.days = days;
  const gift = String(one(p, "gift") ?? "");
  if (CURATED_REWARDS.some((r) => r.id === gift)) values.gift = gift;
  const face = clip(String(one(p, "face") ?? "").replace(/[\u0000-\u001f]/g, ""), 60);
  if (face) values.face = face;
  return { rewardId, values };
}
