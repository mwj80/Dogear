// P554: the reward actions (create, remove, edit), moved as-is from actions.ts. This file is NOT "use server": the
// form actions are still the ones in actions.ts, which call these, so the set of server actions is unchanged.
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail, signErrorUrl } from "@/lib/form-error";
import { PAID_REWARD_TYPES, REWARD_LIMITS } from "@/lib/payout-rules";
import { isUuid } from "@/lib/ids";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { costCents } from "@/lib/rates";
import { recheckHousehold } from "@/lib/check-unlocks";
import { curatedById } from "@/lib/curated-rewards";
import { LEGACY_CUSTOM_DISPLAY, LEGACY_CUSTOM_LABEL } from "@/lib/reward-text";
import { MAX_GOAL_PAGES, PAID_MIN_GOAL_PAGES, isRewardGoal } from "@/lib/goal-pages";
import { ensureBookLocationCount } from "@/lib/book-locations";
import { isHouseholdFrozen } from "@/lib/fraud";
import { rewardEditErrorUrl, rewardFormErrorUrl } from "@/lib/reward-form-state";
import { clip, oneLine } from "@/lib/form-text";
import { householdOfUser } from "./actions-shared";

const FROZEN_MESSAGE = "Rewards are paused on this account while a payment issue is reviewed. Contact support.";

/**
 * P92: a paid reward needs at least PAID_MIN_GOAL_PAGES of reading after it is
 * created. Returns an error message, or null when the goal is big enough.
 * Also returns the kid's current place in the book (the baseline for reach/finish).
 */
async function paidGoalCheck(input: {
  goal: string;
  scope: string;
  pages: number;
  days: number;
  childId: string;
  bookId: string | null;
  /** P543: an already-paid finish-book reward being edited keeps working when its book length is unknown. */
  keepUnknownFinish?: boolean;
}): Promise<{ error: string | null; locAtCreate: number | null }> {
  const min = PAID_MIN_GOAL_PAGES;
  let locAtCreate: number | null = null;
  if (input.scope !== "any" && input.bookId && (input.goal === "reach" || input.goal === "finish")) {
    const prog = await sql()`
      SELECT max_location FROM progress
      WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
      LIMIT 1
    `;
    locAtCreate = Number((prog[0] as { max_location?: number } | undefined)?.max_location ?? 0) || 0;
  }
  if (input.goal === "streak") {
    if (input.pages * input.days < min) {
      return { error: `Paid rewards need at least ${min} pages in total (pages per day × days).`, locAtCreate };
    }
    return { error: null, locAtCreate };
  }
  if (input.goal === "finish") {
    const total = input.bookId ? Number((await ensureBookLocationCount(input.bookId)) ?? 0) : 0;
    // P543 (Matt, Dec 15; security review 485 #4): with an unknown book length the 20-page minimum could not be
    // checked, so a paid finish-book reward was allowed on any book. It is now refused.
    if (!(total > 0) && !input.keepUnknownFinish) {
      return { error: `We can't tell how long this book is yet, so it can't have a paid "finish the book" reward. Pick a goal of at least ${min} pages instead, or try again later.`, locAtCreate };
    }
    if (total > 0 && total - (locAtCreate ?? 0) < min) {
      return { error: `This kid is nearly done with this book. Paid rewards need at least ${min} pages left to read.`, locAtCreate };
    }
    return { error: null, locAtCreate };
  }
  if (input.pages < min) {
    return { error: `Paid rewards need a goal of at least ${min} pages.`, locAtCreate };
  }
  if (input.goal === "reach" && locAtCreate != null && input.pages < locAtCreate + min) {
    return {
      error: `This kid has already reached goal page ${locAtCreate} in this book. Pick goal page ${locAtCreate + min} or later.`,
      locAtCreate
    };
  }
  return { error: null, locAtCreate };
}

// P218: longest streak a reward can ask for (the form takes up to 3650 days).
const MAX_STREAK_DAYS = 3650;

// P211: rewards a kid can have waiting (not yet unlocked) at once, free and paid together. Free reading
// notes had no limit, so one family could pile up thousands of rows (each one is drawn on the dashboard
// and checked on every reading save).
const MAX_ACTIVE_REWARDS_PER_KID = 50;

export async function createFinishReward(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const childId = String(formData.get("child_id") ?? "");
  const bookId = String(formData.get("book_id") ?? "");
  // P602: a blank choice (the assignment form starts with no reward picked) is not a custom reward.
  const submittedCurated = formData.get("curated_id");
  const curatedId = submittedCurated == null ? "amazon-5" : String(submittedCurated);
  const curated = curatedById(curatedId);
  const rewardType = curated && curated.productId ? "gift_card" : "custom";
  const enteredFace = clip(oneLine(formData.get("face_value")), 60);
  // P599: a custom reward needs its own description. It used to fall back to the option label "Custom (no gift card)".
  const faceValue = enteredFace || (rewardType === "custom" ? "" : curated?.label || "Reward");
  const scope = String(formData.get("scope") ?? "book") === "any" ? "any" : "book";
  let goal = String(formData.get("goal") ?? "reach");
  const pages = Number(formData.get("pages") ?? 0);
  const days = Number(formData.get("days") ?? 0);
  // P99: a failed save returns to the form with the message and the parent's choices (no re-typing).
  const failForm = (message: string): never =>
    redirect(signErrorUrl(
      rewardFormErrorUrl(message, {
        kid: childId,
        scope,
        book: bookId,
        goal,
        pages: String(formData.get("pages") ?? ""),
        days: String(formData.get("days") ?? ""),
        gift: curatedId,
        face: String(formData.get("face_value") ?? "")
      })
    ));
  if (curatedId === "") failForm("Choose a reward");
  if (childId && rewardType === "custom" && !enteredFace) failForm("Describe the reward the kid will see");
  if (!childId || !faceValue) failForm("Kid and reward value are required");
  if (!isUuid(childId)) failForm("Kid is not valid");
  if (bookId && !isUuid(bookId)) failForm("Book is not valid");
  if (scope === "any" && (goal === "reach" || goal === "finish")) goal = "read";
  // P170: only the goals the form offers. A made-up goal had no baseline and could unlock at once.
  if (!isRewardGoal(goal)) failForm("Pick what the kid needs to do to earn it");
  if (scope === "book" && !bookId) failForm("Pick a book for a this-book reward");
  if (scope === "book") {
    const onShelf = await sql()`
      SELECT 1 FROM kid_books
      WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
      LIMIT 1
    `;
    if (!onShelf[0]) failForm("That book is not on this kid's reader yet");
  }
  if (goal !== "finish" && (!pages || pages < 1)) {
    failForm("Enter a page count of at least 1");
  }
  if (goal !== "finish" && (!Number.isInteger(pages) || pages > MAX_GOAL_PAGES)) {
    failForm(`Enter a whole page count from 1 to ${MAX_GOAL_PAGES}`);
  }
  if (goal === "streak" && (!days || days < 1)) {
    failForm("Enter at least 1 day for a streak");
  }
  // P218: a whole number of days up to the form's own limit (3650).
  if (goal === "streak" && (!Number.isInteger(days) || days > MAX_STREAK_DAYS)) {
    failForm(`Enter a whole number of days from 1 to ${MAX_STREAK_DAYS}`);
  }

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();

  const child = await db`
    SELECT id FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
  `;
  if (!child[0]) failForm("Kid not in this household");
  if (await isHouseholdFrozen(household.household_id)) failForm(FROZEN_MESSAGE);

  const ratesRows = await db`SELECT * FROM admin_rates LIMIT 1`;
  const rates = ratesRows[0] as {
    robux_dollars_per_100: string;
    gift_multiplier: string;
    pizza_fixed_dollars: string;
    custom_default_dollars: string;
  };
  // P377: no cost rates row (should not happen): a clear message on the form instead of an error page. Nothing is saved.
  if (!rates) failForm("Rewards can't be saved right now because costs are not set up. Nothing was saved. Try again later or contact admin@litloot.net.");
  let cost = 0;
  if (rewardType === "custom") {
    cost = 0;
  } else if (curated && curated.productId && curated.amount > 0) {
    const mult = Number(rates.gift_multiplier || 1);
    cost = Math.round(curated.amount * mult * 100);
  } else {
    cost = costCents({
      rewardType,
      faceValue,
      robuxPer100: Number(rates.robux_dollars_per_100),
      giftMultiplier: Number(rates.gift_multiplier),
      pizzaFixed: Number(rates.pizza_fixed_dollars),
      customDefault: Number(rates.custom_default_dollars)
    });
  }

  let locAtCreate: number | null = null;
  if (cost > 0) {
    const check = await paidGoalCheck({ goal, scope, pages, days, childId, bookId: scope === "any" ? null : bookId });
    if (check.error) failForm(check.error);
    locAtCreate = check.locAtCreate;
  }

  const type =
    goal === "finish" ? "finish_book" : goal === "streak" ? "daily_streak" : "total_pages";
  const base: Record<string, unknown> = goal === "finish" ? {} : goal === "streak" ? { pages, days } : { pages, mode: goal };
  // P92: progress made before the reward existed does not count toward it.
  if (locAtCreate != null) base.loc_at_create = locAtCreate;
  if (goal === "read") {
    if (scope === "any") {
      const total = await db`
        SELECT COALESCE(SUM(pages), 0)::int AS pages
        FROM page_log WHERE child_id = ${childId}::uuid
      `;
      base.pages_at_create = Number((total[0] as { pages: number } | undefined)?.pages ?? 0);
    } else if (bookId) {
      const total = await db`
        SELECT COALESCE(SUM(pages), 0)::int AS pages
        FROM page_log WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
      `;
      base.pages_at_create = Number((total[0] as { pages: number } | undefined)?.pages ?? 0);
    }
  }
  if (curated && curated.productId) {
    base.tremendous_product_id = curated.productId;
    base.tremendous_amount = curated.amount;
  }
  const criteriaJson = JSON.stringify(base);

  // P185: at most REWARD_LIMITS.maxActivePaidPerKid active paid rewards per kid (checked again inside
  // the insert, under the kid's row lock, so two saves at once cannot both add the last one).
  const paidTypes = [...PAID_REWARD_TYPES] as string[];
  const isPaid = cost > 0 || paidTypes.includes(rewardType);
  const paidCapMessage = `This kid already has ${REWARD_LIMITS.maxActivePaidPerKid} paid rewards waiting. Remove one, or wait until one unlocks, before adding another paid reward.`;
  const activePaid = async () => {
    const r = await db`
      SELECT count(*)::int AS n FROM rewards
      WHERE child_id = ${childId}::uuid AND status = 'active'
        AND (cost_cents > 0 OR reward_type = ANY(${paidTypes}::text[]))
    `;
    return Number((r[0] as { n: number } | undefined)?.n ?? 0);
  };
  if (isPaid && (await activePaid()) >= REWARD_LIMITS.maxActivePaidPerKid) failForm(paidCapMessage);
  const tooManyMessage = `This kid already has ${MAX_ACTIVE_REWARDS_PER_KID} rewards waiting. Remove one, or wait until one unlocks, before adding another.`;
  const activeAll = async () => {
    const r = await db`SELECT count(*)::int AS n FROM rewards WHERE child_id = ${childId}::uuid AND status = 'active'`;
    return Number((r[0] as { n: number } | undefined)?.n ?? 0);
  };
  if ((await activeAll()) >= MAX_ACTIVE_REWARDS_PER_KID) failForm(tooManyMessage);

  const bookRef = scope === "any" ? null : bookId;
  const mode = base.mode == null ? null : String(base.mode);
  const pagesText = base.pages == null ? null : String(base.pages);
  const daysText = base.days == null ? null : String(base.days);
  const productId = base.tremendous_product_id == null ? null : String(base.tremendous_product_id);
  const amountText = base.tremendous_amount == null ? null : String(base.tremendous_amount);
  const [, inserted] = await db.transaction([
    db`SELECT id FROM children WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid FOR UPDATE`,
    db`
    INSERT INTO rewards (
      household_id, child_id, reward_type, face_value, cost_cents,
      scope, book_id, criteria_type, criteria_json, status
    )
    SELECT
      ${household.household_id}::uuid,
      ${childId}::uuid,
      ${rewardType},
      ${faceValue},
      ${cost},
      ${scope},
      ${bookRef}::uuid,
      ${type},
      ${criteriaJson}::jsonb,
      'active'
    WHERE NOT EXISTS (
      SELECT 1 FROM rewards r
      WHERE r.child_id = ${childId}::uuid
        AND r.status = 'active'
        AND r.created_at > now() - interval '10 seconds'
        AND r.criteria_type = ${type}
        AND r.scope = ${scope}
        AND r.book_id IS NOT DISTINCT FROM ${bookRef}::uuid
        AND r.reward_type = ${rewardType}
        AND r.face_value = ${faceValue}
        AND r.criteria_json->>'mode' IS NOT DISTINCT FROM ${mode}
        AND r.criteria_json->>'pages' IS NOT DISTINCT FROM ${pagesText}
        AND r.criteria_json->>'days' IS NOT DISTINCT FROM ${daysText}
        AND r.criteria_json->>'tremendous_product_id' IS NOT DISTINCT FROM ${productId}
        AND r.criteria_json->>'tremendous_amount' IS NOT DISTINCT FROM ${amountText}
    )
    AND (
      SELECT count(*) FROM rewards a
      WHERE a.child_id = ${childId}::uuid AND a.status = 'active'
    ) < ${MAX_ACTIVE_REWARDS_PER_KID}
    AND (
      NOT ${isPaid}::boolean
      OR (
        SELECT count(*) FROM rewards p
        WHERE p.child_id = ${childId}::uuid AND p.status = 'active'
          AND (p.cost_cents > 0 OR p.reward_type = ANY(${paidTypes}::text[]))
      ) < ${REWARD_LIMITS.maxActivePaidPerKid}
    )
    RETURNING id
  `
  ]);
  if (!inserted[0] && isPaid && (await activePaid()) >= REWARD_LIMITS.maxActivePaidPerKid) failForm(paidCapMessage);
  if (!inserted[0] && (await activeAll()) >= MAX_ACTIVE_REWARDS_PER_KID) failForm(tooManyMessage);
  if (inserted[0]) {
    await recheckHousehold(household.household_id);
  }
  revalidatePath("/parent");
  revalidatePath("/parent/reward/new");
  revalidatePath("/kid", "layout");
  redirect("/parent/reward/new?added=1");
}

export async function removeReward(formData: FormData) {
  const household = await householdOfUser();
  const rewardId = String(formData.get("reward_id") ?? "");
  if (!rewardId) fail("/parent", "Missing reward");
  if (!isUuid(rewardId)) fail("/parent", "Reward is not valid");
  const db = sql();
  const removed = (await db`
    DELETE FROM rewards
    WHERE id = ${rewardId}::uuid
      AND household_id = ${household.household_id}::uuid
      AND status = 'active'
    RETURNING id
  `) as { id: string }[];
  revalidatePath("/parent");
  revalidatePath("/kid");
  // P455 (Matt, Dec 14): confirm on the Rewards page.
  if (removed[0]) redirect("/parent/reward/new?removed=1");
}

export async function updateReward(formData: FormData) {
  const household = await householdOfUser();
  const rewardId = String(formData.get("reward_id") ?? "");
  // P179: an error keeps the parent on this reward's editor, with the message and what they entered
  // (it used to land on the new-reward form, and the edit was lost). Without a valid id: the banner.
  const failEdit = (message: string): never => {
    if (!isUuid(rewardId)) fail("/parent/reward/new", message);
    redirect(signErrorUrl(
      rewardEditErrorUrl(message, rewardId, {
        goal: String(formData.get("goal") ?? ""),
        pages: String(formData.get("pages") ?? ""),
        days: String(formData.get("days") ?? ""),
        gift: String(formData.get("curated_id") ?? ""),
        face: String(formData.get("face_value") ?? "")
      })
    ));
  };
  if (await isHouseholdFrozen(household.household_id)) failEdit(FROZEN_MESSAGE);
  let faceValue = clip(oneLine(formData.get("face_value")), 60);
  const pages = Number(formData.get("pages") ?? 0);
  const days = Number(formData.get("days") ?? 0);
  if (!rewardId) failEdit("Reward and value are required");
  if (!isUuid(rewardId)) fail("/parent/reward/new", "Reward is not valid");

  const db = sql();
  const rows = await db`
    SELECT reward_type, scope, criteria_type, child_id::text AS child_id, book_id::text AS book_id, cost_cents, criteria_json, face_value
    FROM rewards
    WHERE id = ${rewardId}::uuid
      AND household_id = ${household.household_id}::uuid
      AND status = 'active'
    LIMIT 1
  `;
  const current = rows[0] as
    | {
        reward_type: "robux" | "gift_card" | "pizza" | "custom";
        scope: string;
        criteria_type: string;
        child_id: string;
        book_id: string | null;
        cost_cents: number;
        criteria_json: unknown;
        face_value: string;
      }
    | undefined;
  if (!current) fail("/parent/reward/new", "Waiting reward not found");
  // P599: a custom reward needs its own description, like a new one.
  if (!faceValue) failEdit(current.reward_type === "custom" ? "Describe the reward the kid will see" : "Reward and value are required");
  // P599: the editor shows "Family reward" for a custom reward saved with the old label. Saving that shown name
  // unchanged (for example when only the goal changed) keeps the stored name, so nothing is rewritten.
  if (
    current.reward_type === "custom" &&
    current.face_value === LEGACY_CUSTOM_LABEL &&
    faceValue === LEGACY_CUSTOM_DISPLAY
  ) {
    faceValue = LEGACY_CUSTOM_LABEL;
  }

  let goal = String(formData.get("goal") ?? "reach");
  if (current.scope === "any" && (goal === "reach" || goal === "finish")) goal = "read";
  // P170: only the goals the editor offers.
  if (!isRewardGoal(goal)) failEdit("Pick what the kid needs to do to earn it");
  if (goal !== "finish" && (!pages || pages < 1)) {
    failEdit("Enter a page count of at least 1");
  }
  if (goal !== "finish" && (!Number.isInteger(pages) || pages > MAX_GOAL_PAGES)) {
    failEdit(`Enter a whole page count from 1 to ${MAX_GOAL_PAGES}`);
  }
  if (goal === "streak" && (!days || days < 1)) {
    failEdit("Enter at least 1 day for a streak");
  }
  if (goal === "streak" && (!Number.isInteger(days) || days > MAX_STREAK_DAYS)) {
    failEdit(`Enter a whole number of days from 1 to ${MAX_STREAK_DAYS}`);
  }

  const ratesRows = await db`SELECT * FROM admin_rates LIMIT 1`;
  const rates = ratesRows[0] as {
    robux_dollars_per_100: string;
    gift_multiplier: string;
    pizza_fixed_dollars: string;
    custom_default_dollars: string;
  };
  // P377: same, on the edit form.
  if (!rates) failEdit("Rewards can't be saved right now because costs are not set up. Nothing was saved. Try again later or contact admin@litloot.net.");
  const curatedId = String(formData.get("curated_id") ?? "");
  const curated = curatedId ? curatedById(curatedId) : undefined;
  const patch: Record<string, unknown> =
    goal === "finish" ? {} : goal === "streak" ? { pages, days } : { pages, mode: goal };
  let costSet = false;
  let cost = 0;
  if (current.reward_type === "custom") {
    cost = 0;
    costSet = true;
  } else if (curated && curated.productId) {
    patch.tremendous_product_id = curated.productId;
    patch.tremendous_amount = curated.amount;
    // P600 (Matt approved): keep the cost saved with the reward unless the loot amount changes.
    // Editing only the goal used to recompute the cost at the current fee, so a later fee change
    // changed what a saved reward costs. The saved amount is the loot amount stored with the reward.
    const savedJson = typeof current.criteria_json === "string"
      ? JSON.parse(current.criteria_json || "{}")
      : ((current.criteria_json as Record<string, unknown>) || {});
    const savedAmount = Number((savedJson as { tremendous_amount?: unknown }).tremendous_amount);
    const sameAmount = Number.isFinite(savedAmount) && savedAmount > 0 && savedAmount === Number(curated.amount);
    if (!sameAmount) {
      cost = Math.round(curated.amount * Number(rates.gift_multiplier || 1) * 100);
      costSet = true;
    }
  }
  if (current.reward_type === "gift_card" && !curated?.productId) {
    const existing = await db`SELECT criteria_json FROM rewards WHERE id = ${rewardId}::uuid LIMIT 1`;
    const json = (existing[0] as { criteria_json?: unknown } | undefined)?.criteria_json;
    const parsed = typeof json === "string" ? JSON.parse(json || "{}") : (json || {});
    if (!parsed.tremendous_product_id) failEdit("Choose loot");
  }

  // P92: an edit cannot turn a paid reward into an instant or tiny one.
  const finalCost = costSet ? cost : Number(current.cost_cents || 0);
  if (finalCost > 0) {
    const check = await paidGoalCheck({
      goal, scope: current.scope, pages, days, childId: current.child_id, bookId: current.book_id,
      keepUnknownFinish: current.criteria_type === "finish_book" && Number(current.cost_cents || 0) > 0
    });
    if (check.error) failEdit(check.error);
    const prior = typeof current.criteria_json === "string"
      ? JSON.parse(current.criteria_json || "{}")
      : ((current.criteria_json as Record<string, unknown>) || {});
    // Keep the original baseline; set one only if this reward never had it.
    if (check.locAtCreate != null && prior.loc_at_create == null) patch.loc_at_create = check.locAtCreate;
    if (goal === "read" && prior.pages_at_create == null) {
      const total = current.scope === "any"
        ? await db`SELECT COALESCE(SUM(pages), 0)::int AS pages FROM page_log WHERE child_id = ${current.child_id}::uuid`
        : await db`SELECT COALESCE(SUM(pages), 0)::int AS pages FROM page_log WHERE child_id = ${current.child_id}::uuid AND book_id = ${current.book_id}::uuid`;
      patch.pages_at_create = Number((total[0] as { pages: number } | undefined)?.pages ?? 0);
    }
  }

  const type =
    goal === "finish" ? "finish_book" : goal === "streak" ? "daily_streak" : "total_pages";
  const criteriaJson = JSON.stringify(patch);

  // P185: an edit cannot make this kid's active paid rewards more than REWARD_LIMITS.maxActivePaidPerKid.
  // A reward that is already paid stays allowed; a free one turning paid is counted under the kid's row lock.
  const paidTypes = [...PAID_REWARD_TYPES] as string[];
  const [, updated] = await db.transaction([
    db`SELECT id FROM children WHERE id = ${current.child_id}::uuid FOR UPDATE`,
    db`
    UPDATE rewards
    SET face_value = ${faceValue},
        cost_cents = CASE WHEN ${costSet} THEN ${cost} ELSE cost_cents END,
        criteria_type = ${type},
        criteria_json = COALESCE(criteria_json, '{}'::jsonb) || ${criteriaJson}::jsonb
    WHERE id = ${rewardId}::uuid
      AND household_id = ${household.household_id}::uuid
      AND status = 'active'
      AND (
        rewards.cost_cents > 0
        OR rewards.reward_type = ANY(${paidTypes}::text[])
        OR NOT (${finalCost} > 0)
        OR (
          SELECT count(*) FROM rewards p
          WHERE p.child_id = rewards.child_id AND p.status = 'active' AND p.id <> rewards.id
            AND (p.cost_cents > 0 OR p.reward_type = ANY(${paidTypes}::text[]))
        ) < ${REWARD_LIMITS.maxActivePaidPerKid}
      )
    RETURNING id
  `
  ]);
  const stillActive = updated[0]
    ? true
    : !!(await db`SELECT 1 FROM rewards WHERE id = ${rewardId}::uuid AND household_id = ${household.household_id}::uuid AND status = 'active' LIMIT 1`)[0];
  if (!updated[0] && stillActive) {
    failEdit(`This kid already has ${REWARD_LIMITS.maxActivePaidPerKid} paid rewards waiting. Remove one, or wait until one unlocks, before making this one paid.`);
  }
  await recheckHousehold(household.household_id);
  revalidatePath("/parent");
  revalidatePath("/parent/reward/new");
  revalidatePath("/kid", "layout");
  // P199: the editor came back open from a failed save, so the address still carries that old ?error=.
  // After a good save, go to the plain reward page (same reward anchor) so a reload does not show it again.
  // P448 (Matt, Dec 14): after a successful "Save changes", go to the rewards page with ?saved=<reward id> so that
  // reward can say "Reward saved.". Only when the save actually updated the reward. Display only.
  if (updated[0] && isUuid(rewardId)) redirect(`/parent/reward/new?saved=${rewardId}#reward-${rewardId}`);
  if (formData.get("clear_error") === "1" && isUuid(rewardId)) redirect(`/parent/reward/new#reward-${rewardId}`);
}
