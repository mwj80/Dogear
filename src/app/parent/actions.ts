"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail, signErrorUrl } from "@/lib/form-error";
import { MAX_KIDS_PER_HOUSEHOLD, PAID_REWARD_TYPES, REWARD_LIMITS } from "@/lib/payout-rules";
import { isUuid } from "@/lib/ids";
import { sql } from "@/lib/db";
import { ensureHousehold, familyCode as newFamilyCode } from "@/lib/ensure-household";
import { claimAttempts } from "@/lib/rate-limit";
import { clerkIdentity } from "@/lib/clerk-identity";
import { costCents } from "@/lib/rates";
import { recheckHousehold } from "@/lib/check-unlocks";
import { ensureSchema } from "@/lib/ensure-schema";
import { curatedById } from "@/lib/curated-rewards";
import { giveStarterBooks } from "@/lib/starter-books";
import { MAX_GOAL_PAGES, PAID_MIN_GOAL_PAGES, isRewardGoal } from "@/lib/goal-pages";
import { ensureBookLocationCount } from "@/lib/book-locations";
import { isHouseholdFrozen } from "@/lib/fraud";
import { rewardEditErrorUrl, rewardFormErrorUrl } from "@/lib/reward-form-state";
import { hashPin } from "@/lib/kid-auth";
import { PIN_MESSAGES, pinProblem } from "@/lib/pin";
import { TIME_ZONE_CHANGE_DAYS, householdTimeZone, timeZoneChangeDateLabel } from "@/lib/family-time-zone";
import { DEFAULT_TIME_ZONE, safeTimeZone } from "@/lib/today";
import { NAME_BLOCKED_MESSAGE, USERNAME_MESSAGES, USERNAME_TRIES_MESSAGE, claimUsernameProbe, displayNameProblem, isUniqueViolation, normalizeUsername, usernameHeld, usernameProblem } from "@/lib/username";
import { clip, oneLine } from "@/lib/form-text";
import { KID_AGE_MESSAGE, parseKidAge } from "@/lib/nine-plus";

const FROZEN_MESSAGE = "Rewards are paused on this account while a payment issue is reviewed. Contact support.";

async function householdOfUser() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  return ensureHousehold({ clerkUserId: userId, email, verified });
}

export async function createChild(formData: FormData) {
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }

  const name = clip(oneLine(formData.get("display_name")), 40);
  if (!name) fail("/parent/kid/new", "Enter a name.");
  // P348: kids' names are seen by teachers and classmates; the same rude-word check as usernames (new kids only).
  if (displayNameProblem(name)) fail("/parent/kid/new", NAME_BLOCKED_MESSAGE);
  // P322: the age is optional (3 to 17); blank means unknown, which the shop treats as under 13.
  const kidAge = parseKidAge(formData.get("age"));
  if (!kidAge.ok) fail("/parent/kid/new", KID_AGE_MESSAGE);
  const age = kidAge.ok ? kidAge.age : null;
  // P136: every new kid gets a username the parent picks (they sign in with username + PIN).
  const usernameRaw = String(formData.get("username") ?? "");
  const uProblem = usernameProblem(usernameRaw, name);
  if (uProblem) fail("/parent/kid/new", USERNAME_MESSAGES[uProblem]);
  const username = normalizeUsername(usernameRaw);
  // P139: the PIN is set when the kid is added (typed twice), so the new kid can sign in right away.
  const pin = String(formData.get("pin") ?? "").trim();
  const pin2 = String(formData.get("pin2") ?? "").trim();
  if (pin !== pin2) fail("/parent/kid/new", "The two PINs don't match");
  const pinIssue = pinProblem(pin);
  if (pinIssue) fail("/parent/kid/new", PIN_MESSAGES[pinIssue]);

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();

  // P109: a household can have at most MAX_KIDS_PER_HOUSEHOLD kids (kid creation was unlimited).
  const kidCount = await sql()`SELECT count(*)::int AS n FROM children WHERE household_id = ${household.household_id}::uuid`;
  if (Number((kidCount[0] as { n: number } | undefined)?.n ?? 0) >= MAX_KIDS_PER_HOUSEHOLD) {
    fail("/parent/kid/new", `You can add up to ${MAX_KIDS_PER_HOUSEHOLD} kids. Contact support at admin@litloot.net if you need more.`);
  }

  // P146: every try at a name counts against this account's hourly allowance (a try that works counts too).
  const probe = await claimUsernameProbe(`user:${userId}`);
  if (probe.over) fail("/parent/kid/new", USERNAME_TRIES_MESSAGE);
  const taken = await sql()`SELECT 1 FROM children WHERE lower(username) = ${username} LIMIT 1`;
  if (taken[0] || (await usernameHeld(sql(), username))) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
  // P186: a new kid's reading days follow the zone the family already uses.
  const familyZone = await householdTimeZone(household.household_id);
  let created: Record<string, unknown>[];
  try {
    created = await sql()`
      INSERT INTO children (household_id, display_name, username, pin_hash, timezone, age)
      VALUES (${household.household_id}::uuid, ${name}, ${username}, ${hashPin(pin)}, ${familyZone}, ${age})
      RETURNING id::text AS id
    `;
  } catch (e) {
    // Two parents picking the same username at the same moment: the unique index settles it.
    if (isUniqueViolation(e)) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
    throw e;
  }
  const childId = (created[0] as { id: string } | undefined)?.id;
  // P126: the count above and this insert are separate steps, so simultaneous requests could all pass
  // it. Count again after inserting; a request that finds the family over the cap removes its own kid.
  if (childId) {
    const after = await sql()`SELECT count(*)::int AS n FROM children WHERE household_id = ${household.household_id}::uuid`;
    if (Number((after[0] as { n: number } | undefined)?.n ?? 0) > MAX_KIDS_PER_HOUSEHOLD) {
      await sql()`DELETE FROM children WHERE id = ${childId}::uuid`;
      fail("/parent/kid/new", `You can add up to ${MAX_KIDS_PER_HOUSEHOLD} kids. Contact support at admin@litloot.net if you need more.`);
    }
  }
  if (childId) await giveStarterBooks(childId, "parent");

  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
  // P466: confirm the new kid on the Kids page; the page looks the name up from the kid id.
  if (childId) redirect(`/parent/kid/new?kidadded=${childId}`);
}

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
  const curatedId = String(formData.get("curated_id") ?? "amazon-5");
  const curated = curatedById(curatedId);
  const rewardType = curated && curated.productId ? "gift_card" : "custom";
  const faceValue = clip(oneLine(formData.get("face_value")), 60) || curated?.label || "Reward";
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
  const faceValue = clip(oneLine(formData.get("face_value")), 60);
  const pages = Number(formData.get("pages") ?? 0);
  const days = Number(formData.get("days") ?? 0);
  if (!rewardId || !faceValue) failEdit("Reward and value are required");
  if (!isUuid(rewardId)) fail("/parent/reward/new", "Reward is not valid");

  const db = sql();
  const rows = await db`
    SELECT reward_type, scope, criteria_type, child_id::text AS child_id, book_id::text AS book_id, cost_cents, criteria_json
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
      }
    | undefined;
  if (!current) fail("/parent/reward/new", "Waiting reward not found");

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
    cost = Math.round(curated.amount * Number(rates.gift_multiplier || 1) * 100);
    costSet = true;
  }
  if (current.reward_type === "gift_card" && !curated?.productId) {
    const existing = await db`SELECT criteria_json FROM rewards WHERE id = ${rewardId}::uuid LIMIT 1`;
    const json = (existing[0] as { criteria_json?: unknown } | undefined)?.criteria_json;
    const parsed = typeof json === "string" ? JSON.parse(json || "{}") : (json || {});
    if (!parsed.tremendous_product_id) failEdit("Choose a gift card");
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

/** P258: how many new family codes one family can make per day. */
const FAMILY_CODE_ROTATIONS_PER_DAY = 5;

/**
 * P258: a parent replaces their family code (it was shared too widely). The old code stops working at once:
 * kid sign-in looks the household up by its current code. Kids with a username sign in without the family
 * code and are not affected. Only the signed-in parent's own household is changed (the id comes from their
 * session, never from the form).
 */
export async function rotateFamilyCode() {
  const household = await householdOfUser();
  await ensureSchema();
  const back = "/parent/settings";
  const claim = await claimAttempts([
    { key: `famcode:${household.household_id}`, max: FAMILY_CODE_ROTATIONS_PER_DAY, windowSeconds: 86400 }
  ]);
  if (claim.over) {
    fail(back, `You can make a new family code up to ${FAMILY_CODE_ROTATIONS_PER_DAY} times a day. Try again tomorrow.`);
  }
  const db = sql();
  let made = false;
  for (let attempt = 0; attempt < 5 && !made; attempt++) {
    try {
      const rows = await db`
        UPDATE households
        SET family_code = ${newFamilyCode()}
        WHERE id = ${household.household_id}::uuid
          AND parent_user_id = ${household.user_id}::uuid
        RETURNING id
      `;
      made = !!rows[0];
      if (!made) break;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  if (!made) {
    await claim.release();
    fail(back, "Could not make a new family code. Try again.");
  }
  revalidatePath(back);
  // Only a fixed word travels in the URL, never the code.
  redirect(`${back}?famcode=new`);
}

/**
 * P264: turn offline reading credit on or off for the whole family (households.offline_credit_off; on by default).
 * Only fixed words travel in the URL.
 */
export async function setOfflineCredit(formData: FormData) {
  const household = await householdOfUser();
  const back = "/parent/settings";
  const off = String(formData.get("offline_credit") ?? "") === "off";
  try {
    await sql()`
      UPDATE households SET offline_credit_off = ${off}
      WHERE id = ${household.household_id}::uuid
        AND parent_user_id = ${household.user_id}::uuid
    `;
  } catch {
    redirect(`${back}?offline=unavailable#offline-reading`);
  }
  revalidatePath(back);
  revalidatePath("/kid", "layout");
  redirect(`${back}?offline=${off ? "off" : "on"}#offline-reading`);
}

export async function updateParentName(formData: FormData) {
  const { userId } = await auth();
  if (!userId) return;
  const name = clip(oneLine(formData.get("display_name")), 60);
  // P459 (Matt, Dec 14): a blank (or spaces-only) name is not saved, and Settings says "Enter a name."
  if (!name) redirect("/parent/settings?name=blank");

  await ensureSchema();
  const db = sql();
  await db`
    UPDATE users
    SET display_name = ${name}
    WHERE clerk_user_id = ${userId}
  `;
  revalidatePath("/parent");
  revalidatePath("/parent/settings");
  // P452 (Matt, Dec 14): confirm the save on Settings.
  redirect("/parent/settings?name=saved");
}

/**
 * P186: save this device's time zone as the family's. Every kid in the household gets it, so reading
 * days (page_log days, today's pages, streaks) follow it. Earlier reading days stay as recorded, and
 * payout day limits stay on America/New_York.
 * P196: the first save is free; after that the family zone can change once every 30 days
 * (households.time_zone_saved_at). Saving the zone every kid already has is not a change and is not
 * recorded. A refused save changes nothing and says when the next change is allowed.
 */
export async function saveFamilyTimeZone(formData: FormData) {
  const household = await householdOfUser();
  const raw = String(formData.get("time_zone") ?? "").trim();
  const tz = safeTimeZone(raw);
  if (tz !== raw && raw !== DEFAULT_TIME_ZONE) return;
  const db = sql();
  try {
    // The database must know the zone too, or nothing is saved.
    await db`SELECT (now() AT TIME ZONE ${tz})::date AS d`;
  } catch {
    return;
  }
  await ensureSchema();
  // One statement, so the check and the change cannot be split: the household row is claimed only
  // when it is the first save or the last change is 30+ days old, and only if some kid would change.
  const res = await db`
    WITH claim AS (
      UPDATE households SET time_zone_saved_at = now()
      WHERE id = ${household.household_id}::uuid
        AND (time_zone_saved_at IS NULL OR time_zone_saved_at <= now() - make_interval(days => ${TIME_ZONE_CHANGE_DAYS}))
        AND EXISTS (SELECT 1 FROM children WHERE household_id = ${household.household_id}::uuid AND timezone IS DISTINCT FROM ${tz})
      RETURNING id
    ), upd AS (
      UPDATE children SET timezone = ${tz}
      WHERE household_id = ${household.household_id}::uuid AND timezone IS DISTINCT FROM ${tz}
        AND EXISTS (SELECT 1 FROM claim)
      RETURNING id
    )
    SELECT (SELECT count(*) FROM claim)::int AS claimed, (SELECT count(*) FROM upd)::int AS changed
  `;
  if (Number((res[0] as { claimed?: number } | undefined)?.claimed ?? 0) === 0) {
    const why = await db`
      SELECT (SELECT count(*) FROM children WHERE household_id = ${household.household_id}::uuid AND timezone IS DISTINCT FROM ${tz})::int AS would_change,
             (SELECT time_zone_saved_at + make_interval(days => ${TIME_ZONE_CHANGE_DAYS}) FROM households WHERE id = ${household.household_id}::uuid)::text AS next_at
    `;
    const w = why[0] as { would_change?: number; next_at?: string | null } | undefined;
    if (Number(w?.would_change ?? 0) > 0 && w?.next_at) {
      const when = timeZoneChangeDateLabel(w.next_at);
      fail("/parent", `The family time zone was changed recently, so it can't be changed again yet. You can change it again on ${when}.`);
    }
    return; // same zone as every kid already has: nothing to change
  }
  revalidatePath("/parent");
  revalidatePath("/parent/kid", "layout");
  revalidatePath("/kid", "layout");
  // P462 (Matt, Dec 14): confirm the saved family time zone on the parent dashboard.
  redirect("/parent?tz=saved");
}
