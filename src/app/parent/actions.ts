"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { MAX_KIDS_PER_HOUSEHOLD } from "@/lib/payout-rules";
import { isUuid } from "@/lib/ids";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { requireAdmin } from "@/lib/admin";
import { ensurePageLog } from "@/lib/page-log";
import { costCents } from "@/lib/rates";
import { recheckHousehold } from "@/lib/check-unlocks";
import { ensureSchema } from "@/lib/ensure-schema";
import { curatedById } from "@/lib/curated-rewards";
import { giveStarterBooks } from "@/lib/starter-books";
import { MAX_GOAL_PAGES, PAID_MIN_GOAL_PAGES, isRewardGoal } from "@/lib/goal-pages";
import { ensureBookLocationCount } from "@/lib/book-locations";
import { isHouseholdFrozen } from "@/lib/fraud";
import { rewardFormErrorUrl } from "@/lib/reward-form-state";
import { hashPin } from "@/lib/kid-auth";
import { PIN_MESSAGES, pinProblem } from "@/lib/pin";
import { USERNAME_MESSAGES, USERNAME_TRIES_MESSAGE, claimUsernameProbe, isUniqueViolation, normalizeUsername, usernameHeld, usernameProblem } from "@/lib/username";

const FROZEN_MESSAGE = "Rewards are paused on this account while a payment issue is reviewed. Contact support.";

async function householdOfUser() {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  return ensureHousehold({ clerkUserId: userId, email, verified });
}

export async function createChild(formData: FormData) {
  const { userId } = await auth();
  if (!userId) {
    throw new Error("Not signed in");
  }

  const name = String(formData.get("display_name") ?? "").trim().slice(0, 40);
  if (!name) fail("/parent/kid/new", "Name is required");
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
    fail("/parent/kid/new", `You can add up to ${MAX_KIDS_PER_HOUSEHOLD} kids. Contact support at info@litloot.net if you need more.`);
  }

  // P146: every try at a name counts against this account's hourly allowance (a try that works counts too).
  const probe = await claimUsernameProbe(`user:${userId}`);
  if (probe.over) fail("/parent/kid/new", USERNAME_TRIES_MESSAGE);
  const taken = await sql()`SELECT 1 FROM children WHERE lower(username) = ${username} LIMIT 1`;
  if (taken[0] || (await usernameHeld(sql(), username))) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
  let created: Record<string, unknown>[];
  try {
    created = await sql()`
      INSERT INTO children (household_id, display_name, username, pin_hash)
      VALUES (${household.household_id}::uuid, ${name}, ${username}, ${hashPin(pin)})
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
      fail("/parent/kid/new", `You can add up to ${MAX_KIDS_PER_HOUSEHOLD} kids. Contact support at info@litloot.net if you need more.`);
    }
  }
  if (childId) await giveStarterBooks(childId, "parent");

  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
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

export async function createFinishReward(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const childId = String(formData.get("child_id") ?? "");
  const bookId = String(formData.get("book_id") ?? "");
  const curatedId = String(formData.get("curated_id") ?? "amazon-5");
  const curated = curatedById(curatedId);
  const rewardType = curated && curated.productId ? "gift_card" : "custom";
  const faceValue = String(formData.get("face_value") ?? "").trim().slice(0, 60) || curated?.label || "Reward";
  const scope = String(formData.get("scope") ?? "book") === "any" ? "any" : "book";
  let goal = String(formData.get("goal") ?? "reach");
  const pages = Number(formData.get("pages") ?? 0);
  const days = Number(formData.get("days") ?? 0);
  // P99: a failed save returns to the form with the message and the parent's choices (no re-typing).
  const failForm = (message: string): never =>
    redirect(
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
    );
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
  if (!rates) throw new Error("Admin rates are not configured");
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
  if (locAtCreate != null) (base as any).loc_at_create = locAtCreate;
  if (goal === "read") {
    if (scope === "any") {
      const total = await db`
        SELECT COALESCE(SUM(pages), 0)::int AS pages
        FROM page_log WHERE child_id = ${childId}::uuid
      `;
      (base as any).pages_at_create = Number((total[0] as { pages: number } | undefined)?.pages ?? 0);
    } else if (bookId) {
      const total = await db`
        SELECT COALESCE(SUM(pages), 0)::int AS pages
        FROM page_log WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
      `;
      (base as any).pages_at_create = Number((total[0] as { pages: number } | undefined)?.pages ?? 0);
    }
  }
  if (curated && curated.productId) {
    (base as any).tremendous_product_id = curated.productId;
    (base as any).tremendous_amount = curated.amount;
  }
  const criteriaJson = JSON.stringify(base);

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
    RETURNING id
  `
  ]);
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
  await db`
    DELETE FROM rewards
    WHERE id = ${rewardId}::uuid
      AND household_id = ${household.household_id}::uuid
      AND status = 'active'
  `;
  revalidatePath("/parent");
  revalidatePath("/kid");
}

export async function updateReward(formData: FormData) {
  const household = await householdOfUser();
  if (await isHouseholdFrozen(household.household_id)) fail("/parent/reward/new", FROZEN_MESSAGE);
  const rewardId = String(formData.get("reward_id") ?? "");
  const faceValue = String(formData.get("face_value") ?? "").trim().slice(0, 60);
  const pages = Number(formData.get("pages") ?? 0);
  const days = Number(formData.get("days") ?? 0);
  if (!rewardId || !faceValue) fail("/parent/reward/new", "Reward and value are required");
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
  if (!current) fail("/parent/reward/new", "Active reward not found");

  let goal = String(formData.get("goal") ?? "reach");
  if (current.scope === "any" && (goal === "reach" || goal === "finish")) goal = "read";
  // P170: only the goals the editor offers.
  if (!isRewardGoal(goal)) fail("/parent/reward/new", "Pick what the kid needs to do to earn it");
  if (goal !== "finish" && (!pages || pages < 1)) {
    fail("/parent/reward/new", "Enter a page count of at least 1");
  }
  if (goal !== "finish" && (!Number.isInteger(pages) || pages > MAX_GOAL_PAGES)) {
    fail("/parent/reward/new", `Enter a whole page count from 1 to ${MAX_GOAL_PAGES}`);
  }
  if (goal === "streak" && (!days || days < 1)) {
    fail("/parent/reward/new", "Enter at least 1 day for a streak");
  }

  const ratesRows = await db`SELECT * FROM admin_rates LIMIT 1`;
  const rates = ratesRows[0] as {
    robux_dollars_per_100: string;
    gift_multiplier: string;
    pizza_fixed_dollars: string;
    custom_default_dollars: string;
  };
  if (!rates) throw new Error("Admin rates are not configured");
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
    if (!parsed.tremendous_product_id) fail("/parent/reward/new", "Choose a gift card");
  }

  // P92: an edit cannot turn a paid reward into an instant or tiny one.
  const finalCost = costSet ? cost : Number(current.cost_cents || 0);
  if (finalCost > 0) {
    const check = await paidGoalCheck({ goal, scope: current.scope, pages, days, childId: current.child_id, bookId: current.book_id });
    if (check.error) fail("/parent/reward/new", check.error);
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

  await db`
    UPDATE rewards
    SET face_value = ${faceValue},
        cost_cents = CASE WHEN ${costSet} THEN ${cost} ELSE cost_cents END,
        criteria_type = ${type},
        criteria_json = COALESCE(criteria_json, '{}'::jsonb) || ${criteriaJson}::jsonb
    WHERE id = ${rewardId}::uuid
      AND household_id = ${household.household_id}::uuid
      AND status = 'active'
  `;
  await recheckHousehold(household.household_id);
  revalidatePath("/parent");
  revalidatePath("/parent/reward/new");
  revalidatePath("/kid", "layout");
}

/** Resets this household to a mid-book test state with a representative reward set and a demo class. */
export async function resetDemo() {
  throw new Error("Reset demo is retired");
  if (process.env.LITLOOT_DEMO !== "1") throw new Error("Demo reset is disabled");
  await requireAdmin();
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId!, email, verified });
  const db = sql();
  const hid = household.household_id;
  const uid = household.user_id;
  await ensurePageLog();
  await ensureSchema();

  // Reset progress and clear logs/rewards
  await db`
    DELETE FROM page_log pl
    USING children c
    WHERE pl.child_id = c.id
      AND c.household_id = ${hid}::uuid
  `;

  await db`
    DELETE FROM progress p
    USING children c
    WHERE p.child_id = c.id
      AND c.household_id = ${hid}::uuid
  `;

  await db`
    DELETE FROM kid_books kb
    USING children c
    WHERE kb.child_id = c.id
      AND c.household_id = ${hid}::uuid
  `;

    await db`DELETE FROM rewards WHERE household_id = ${hid}::uuid`;

  // Clean prior demo classes
  await db`
    DELETE FROM classes
    WHERE teacher_user_id = ${uid}::uuid AND name = 'Demo Reading Class'
  `;

  const ratesRows = await db`SELECT * FROM admin_rates LIMIT 1`;
  const rates = ratesRows[0] as {
    robux_dollars_per_100: string;
    gift_multiplier: string;
    pizza_fixed_dollars: string;
    custom_default_dollars: string;
  } | undefined;
  const kids = (await db`
    SELECT id FROM children WHERE household_id = ${hid}::uuid ORDER BY created_at
  `) as { id: string }[];
  const books = (await db`SELECT id FROM books ORDER BY title LIMIT 2`) as {
    id: string;
  }[];
  const bookId = books[0]?.id;
  const bookId2 = books[1]?.id ?? bookId;

  // Seed public-domain books if missing (using proxy to avoid CORS)
  const bookSeeds = [
    { title: "Alice’s Adventures in Wonderland", author: "Lewis Carroll", slug: "alice", price: 0, url: "https://www.gutenberg.org/cache/epub/11/pg11.epub" },
    { title: "Pride and Prejudice", author: "Jane Austen", slug: "pride", price: 50, url: "https://www.gutenberg.org/cache/epub/1342/pg1342.epub" },
    { title: "The Adventures of Sherlock Holmes", author: "Arthur Conan Doyle", slug: "sherlock", price: 0, url: "https://www.gutenberg.org/cache/epub/1661/pg1661.epub" },
    { title: "Treasure Island", author: "Robert Louis Stevenson", slug: "treasure", price: 50, url: "https://www.gutenberg.org/cache/epub/120/pg120.epub" },
    { title: "Frankenstein", author: "Mary Shelley", slug: "frankenstein", price: 0, url: "https://www.gutenberg.org/cache/epub/84/pg84.epub" }
  ];

  for (const b of bookSeeds) {
    const path = `/api/epub?url=${encodeURIComponent(b.url)}`;
    await db`
      INSERT INTO books (title, author, slug, price_cents, epub_path)
      VALUES (${b.title}, ${b.author}, ${b.slug}, ${b.price}, ${path})
      ON CONFLICT (slug) DO UPDATE SET
        price_cents = EXCLUDED.price_cents,
        epub_path = EXCLUDED.epub_path,
        title = EXCLUDED.title,
        author = EXCLUDED.author
    `;
  }

  // Explicitly add free books (alice, sherlock) to each kid
  const freeBooks = await db`SELECT id FROM books WHERE slug IN ('alice', 'sherlock', 'oz', 'peter-pan')`;
  for (const kid of kids) {
    for (const free of freeBooks as { id: string }[]) {
      await db`
        INSERT INTO kid_books (child_id, book_id, purchased_by)
        VALUES (${kid.id}::uuid, ${free.id}::uuid, 'parent')
        ON CONFLICT DO NOTHING
      `;
      await db`
        INSERT INTO progress (child_id, book_id, max_location, total_locations)
        VALUES (${kid.id}::uuid, ${free.id}::uuid, 0, 0)
        ON CONFLICT (child_id, book_id) DO NOTHING
      `;
    }
  }


  if (bookId) {
    await db`
      INSERT INTO page_log (child_id, book_id, day, pages)
      SELECT c.id, ${bookId}::uuid, CURRENT_DATE - 2, 5
      FROM children c
      WHERE c.household_id = ${hid}::uuid
      UNION ALL
      SELECT c.id, ${bookId}::uuid, CURRENT_DATE - 1, 5
      FROM children c
      WHERE c.household_id = ${hid}::uuid
    `;
  }

  if (rates && bookId) {
    const robuxPer100 = Number(rates!.robux_dollars_per_100);
    const giftMultiplier = Number(rates!.gift_multiplier);
    const pizzaFixed = Number(rates!.pizza_fixed_dollars);
    const customDefault = Number(rates!.custom_default_dollars);
    const samples = [
      {
        type: "robux" as const,
        face: "400 Robux",
        scope: "book",
        criteria: "total_pages",
        json: JSON.stringify({ pages: 20, mode: "reach" })
      },
      {
        type: "gift_card" as const,
        face: "$5",
        scope: "book",
        criteria: "total_pages",
        json: JSON.stringify({ pages: 15, mode: "read" })
      },
      {
        type: "pizza" as const,
        face: "Personal pan pizza",
        scope: "book",
        criteria: "finish_book",
        json: "{}"
      },
      {
        type: "robux" as const,
        face: "800 Robux",
        scope: "any",
        criteria: "total_pages",
        json: JSON.stringify({ pages: 25, mode: "read" })
      },
      {
        type: "gift_card" as const,
        face: "$10",
        scope: "any",
        criteria: "daily_streak",
        json: JSON.stringify({ pages: 5, days: 3 })
      }
    ];

    for (const kid of kids) {
      for (const sample of samples) {
        const cost = costCents({
          rewardType: sample.type,
          faceValue: sample.face,
          robuxPer100,
          giftMultiplier,
          pizzaFixed,
          customDefault
        });
        if (sample.scope === "any") {
          await db`
            INSERT INTO rewards (
              household_id, child_id, reward_type, face_value, cost_cents,
              scope, book_id, criteria_type, criteria_json, status
            )
            VALUES (
              ${hid}::uuid,
              ${kid.id}::uuid,
              ${sample.type},
              ${sample.face},
              ${cost},
              'any',
              NULL,
              ${sample.criteria},
              ${sample.json}::jsonb,
              'active'
            )
          `;
        } else {
          await db`
            INSERT INTO rewards (
              household_id, child_id, reward_type, face_value, cost_cents,
              scope, book_id, criteria_type, criteria_json, status
            )
            VALUES (
              ${hid}::uuid,
              ${kid.id}::uuid,
              ${sample.type},
              ${sample.face},
              ${cost},
              'book',
              ${bookId}::uuid,
              ${sample.criteria},
              ${sample.json}::jsonb,
              'active'
            )
          `;
        }
      }
    }
  }

  // Seed demo class with mixed assignments
  if (kids.length > 0 && bookId) {
    const classRows = await db`
      INSERT INTO classes (teacher_user_id, name)
      VALUES (${uid}::uuid, 'Demo Reading Class')
      RETURNING id
    `;
    const classId = (classRows[0] as { id: string }).id;

    for (const kid of kids) {
      await db`
        INSERT INTO enrollments (class_id, child_id)
        VALUES (${classId}::uuid, ${kid.id}::uuid)
        ON CONFLICT DO NOTHING
      `;
    }

    // Assignments: overdue finish (some done), future pages, overdue pages
    await db`
      INSERT INTO assignments (class_id, title, book_id, criteria_type, criteria_json, due_date)
      VALUES
        (${classId}::uuid, 'Finish the story', ${bookId}::uuid, 'finish_book', '{}'::jsonb, CURRENT_DATE - 3),
        (${classId}::uuid, 'Read 10 pages', ${bookId2}::uuid, 'total_pages', '{"pages": 10}'::jsonb, CURRENT_DATE + 2),
        (${classId}::uuid, 'Read 8 pages', ${bookId}::uuid, 'total_pages', '{"pages": 8}'::jsonb, CURRENT_DATE - 1)
    `;

    // Vary progress: first kid finishes book1, others partial
    if (kids[0]) {
      await db`
        UPDATE progress
        SET max_location = GREATEST(COALESCE(total_locations, 20) - 1, 15),
            updated_at = now()
        WHERE child_id = ${kids[0].id}::uuid AND book_id = ${bookId}::uuid
      `;
    }
    // Add extra pages for first kid to help unlock a reward
    if (kids[0] && bookId) {
      await db`
        INSERT INTO page_log (child_id, book_id, day, pages)
        VALUES (${kids[0].id}::uuid, ${bookId}::uuid, CURRENT_DATE, 12)
      `;
    }
  }

  await db`
    UPDATE households
    SET pot_available_cents = 4000
    WHERE id = ${hid}::uuid
  `;
  await db`
    INSERT INTO ledger (household_id, kind, amount_cents, note)
    VALUES (${hid}::uuid, 'adjust', 4000, 'Demo reset to $40')
  `;

  // Recheck to unlock any met rewards
  await recheckHousehold(hid);

  revalidatePath("/parent");
  revalidatePath("/kid");
  revalidatePath("/teacher");
}

export async function updateParentName(formData: FormData) {
  const { userId } = await auth();
  if (!userId) return;
  const name = String(formData.get("display_name") ?? "").trim().slice(0, 60);
  if (!name) return;

  await ensureSchema();
  const db = sql();
  await db`
    UPDATE users
    SET display_name = ${name}
    WHERE clerk_user_id = ${userId}
  `;
  revalidatePath("/parent");
  revalidatePath("/parent/settings");
}
