import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { ensurePageLog } from "./page-log";
import { bookIsFinishedWithTolerance, ensureBookLocationCount } from "./book-locations";
import { createTremendousLink, getTremendousOrderLink } from "./tremendous";
import { sendEmail } from "./email";
import { etDayOf, shiftDay } from "./today";
import { isChildHouseholdFrozen, isHouseholdFrozen } from "./fraud";

type RewardRow = {
  id: string;
  household_id: string;
  child_id: string;
  cost_cents: number;
  face_value: string;
  reward_type: string;
  criteria_type: string;
  scope: string;
  book_id: string | null;
  criteria_json: { pages?: number; days?: number; mode?: string } | string | null;
};

function criteriaOf(reward: RewardRow) {
  const json =
    typeof reward.criteria_json === "string"
      ? (JSON.parse(reward.criteria_json) as {
          pages?: number;
          days?: number;
          mode?: string;
        })
      : reward.criteria_json;
  const mode =
    reward.scope === "any" || json?.mode === "read" ? "read" : "reach";
  return {
    pages: Number(json?.pages ?? 0),
    days: Number(json?.days ?? 0),
    mode
  };
}

export function streakEndingToday(
  byDay: Map<string, number>,
  today: string,
  perDay: number
) {
  let cursor = (byDay.get(today) ?? 0) < perDay ? shiftDay(today, -1) : today;
  let streak = 0;
  while (true) {
    if ((byDay.get(cursor) ?? 0) < perDay) break;
    streak += 1;
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

async function spendAndUnlock(reward: RewardRow, note: string) {
  const db = sql();

  // Claim first so a second check cannot spend again.
  const claimed = await db`
    UPDATE rewards
    SET status = 'unlocked',
        unlocked_at = now()
    WHERE id = ${reward.id}::uuid AND status = 'active'
    RETURNING id
  `;
  if (!claimed[0]) return false;

  const cost = Number(reward.cost_cents);
  const debit = await db`
    WITH locked AS (
      SELECT pot_available_cents
      FROM households
      WHERE id = ${reward.household_id}::uuid
      FOR UPDATE
    )
    UPDATE households h
    SET pot_available_cents = h.pot_available_cents - LEAST(h.pot_available_cents, ${cost})
    FROM locked
    WHERE h.id = ${reward.household_id}::uuid
    RETURNING LEAST(locked.pot_available_cents, ${cost}) AS spent
  `;
  const spend = Number((debit[0] as { spent: number } | undefined)?.spent ?? 0);
  const shortfall = Math.max(0, cost - spend);

  if (spend > 0) {
    await db`
      INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
      VALUES (
        ${reward.household_id}::uuid,
        'spend',
        ${spend},
        ${reward.id}::uuid,
        ${note}
      )
    `;
  }
  await db`
    UPDATE rewards
    SET shortfall_cents = ${shortfall}
    WHERE id = ${reward.id}::uuid
  `;
  return true;
}

function providerFor(rewardType: string) {
  if (rewardType === "robux") return "roblox";
  if (rewardType === "clash_royale") return "clash_royale";
  if (rewardType === "gift_card") return "gift_card";
  return null;
}

export async function recipientForChild(childId: string) {
  const db = sql();
  const rows = await db`
    SELECT c.display_name, u.email
    FROM children c
    JOIN households h ON h.id = c.household_id
    JOIN users u ON u.id = h.parent_user_id
    WHERE c.id = ${childId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as { display_name?: string; email?: string } | undefined;
  return { name: row?.display_name || "LitLoot", email: row?.email || "" };
}

function emailOk(email: string) {
  return !!email && !email.toLowerCase().endsWith(".invalid");
}

async function queueRelease(reward: RewardRow, childId: string) {
  const provider = providerFor(reward.reward_type);
  if (!provider) return;
  const db = sql();
  // Game-account IDs are mothballed for gift cards. Reserved for future direct-to-game transfers.
  const identifier = "";

  const json = typeof reward.criteria_json === "string"
    ? JSON.parse(reward.criteria_json || "{}")
    : reward.criteria_json || {};
  const productId = json.tremendous_product_id as string | undefined;
  const amount = Number(json.tremendous_amount || 0) || Math.max(1, Number(reward.cost_cents || 0) / 100 || 5);

  const shortRow = await db`
    SELECT shortfall_cents FROM rewards WHERE id = ${reward.id}::uuid LIMIT 1
  `;
  const shortfall = Number(
    (shortRow[0] as { shortfall_cents?: number } | undefined)?.shortfall_cents ?? 0
  );

  let code: string | null = null;
  let status: string;
  let note = "";
  if (!productId) {
    status = "failed";
    note = "needs_product";
  } else if (shortfall > 0) {
    status = "awaiting_funds";
  } else {
    const recipient = await recipientForChild(childId);
    if (!emailOk(recipient.email)) {
      status = "failed";
      note = "needs_email";
    } else {
      const link = await createTremendousLink({
        amount,
        productId,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        externalId: `reward-${reward.id}`
      });
      if (link) {
        code = link;
        status = "pending";
      } else {
        console.error("Tremendous order failed for reward", reward.id, productId, amount);
        status = "failed";
      }
    }
  }

  await db`
    INSERT INTO reward_releases (reward_id, child_id, provider, identifier, face_value, status, code)
    VALUES (
      ${reward.id}::uuid,
      ${childId}::uuid,
      ${provider},
      ${note || identifier},
      ${reward.face_value},
      ${status},
      ${code}
    )
    ON CONFLICT (reward_id) DO NOTHING
  `;
}

export async function checkUnlocks(
  childId: string,
  bookId: string
): Promise<{ id: string; face_value: string }[]> {
  const db = sql();
  // A frozen household (dispute or fraud warning) earns no unlocks and spends nothing.
  if (await isChildHouseholdFrozen(childId)) return [];
  await ensurePageLog();
  const progress = await db`
    SELECT max_location, total_locations
    FROM progress
    WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
    LIMIT 1
  `;
  const row = progress[0] as
    | { max_location: number; total_locations: number }
    | undefined;
  if (!row) return [];

  const maxLoc = Number(row.max_location);
  const storedTotal = Number(row.total_locations);
  // Finish only against the server-counted length, not a client or spoofed total.
  const serverTotal = await ensureBookLocationCount(bookId);
  const finished = bookIsFinishedWithTolerance(maxLoc, serverTotal, storedTotal);

  const todayRow = await db`SELECT (now() AT TIME ZONE 'America/New_York')::date::text AS today`;
  const today = String((todayRow[0] as { today: string }).today);

  const readRows = await db`
    SELECT book_id::text AS book_id, COALESCE(SUM(pages), 0)::int AS pages
    FROM page_log
    WHERE child_id = ${childId}::uuid
    GROUP BY book_id
  `;
  const readByBook = new Map<string, number>();
  let readAcross = 0;
  for (const entry of readRows as { book_id: string; pages: number }[]) {
    const pages = Number(entry.pages);
    readByBook.set(entry.book_id, pages);
    readAcross += pages;
  }
  const readThis = readByBook.get(bookId) ?? 0;

  const dayRows = await db`
    SELECT day::text AS day, book_id::text AS book_id, SUM(pages)::int AS pages
    FROM page_log
    WHERE child_id = ${childId}::uuid
    GROUP BY day, book_id
  `;
  const thisByDay = new Map<string, number>();
  const anyByDay = new Map<string, number>();
  for (const entry of dayRows as { day: string; book_id: string; pages: number }[]) {
    const pages = Number(entry.pages);
    anyByDay.set(entry.day, (anyByDay.get(entry.day) ?? 0) + pages);
    if (entry.book_id === bookId) thisByDay.set(entry.day, pages);
  }

  const rewards = await db`
    SELECT id, household_id, child_id, cost_cents, face_value, reward_type, criteria_type, scope, book_id, criteria_json, created_at::text AS created_at
    FROM rewards
    WHERE child_id = ${childId}::uuid
      AND status = 'active'
      AND criteria_type IN ('finish_book', 'total_pages', 'daily_streak')
      AND (book_id = ${bookId}::uuid OR scope = 'any')
    ORDER BY (criteria_json->>'pages')::int NULLS LAST, created_at
  `;

  const unlocked: { id: string; face_value: string }[] = [];

  for (const reward of rewards as RewardRow[]) {
    const { pages, days, mode } = criteriaOf(reward);
    const json = typeof reward.criteria_json === "string"
      ? JSON.parse(reward.criteria_json || "{}")
      : reward.criteria_json || {};
    const baseline = Number((json as { pages_at_create?: number }).pages_at_create ?? 0) || 0;
    const created = etDayOf((reward as { created_at?: string }).created_at);
    let met = false;
    if (reward.criteria_type === "daily_streak") {
      const source = new Map<string, number>();
      const raw = reward.scope === "any" ? anyByDay : thisByDay;
      for (const [day, n] of raw) {
        if (!created || day >= created) source.set(day, n);
      }
      met = pages > 0 && days > 0 && streakEndingToday(source, today, pages) >= days;
    } else if (reward.scope === "any") {
      met = pages > 0 && Math.max(0, readAcross - baseline) >= pages;
    } else if (reward.criteria_type === "finish_book") {
      met = finished;
    } else if (mode === "read") {
      met = pages > 0 && Math.max(0, readThis - baseline) >= pages;
    } else {
      met = pages > 0 && maxLoc >= pages;
    }
    if (!met) continue;
    // P92: a paid reach/finish goal needs reading past where the kid was when the
    // reward was created, so earlier progress cannot unlock it on the spot.
    const locAtCreate = (json as { loc_at_create?: number }).loc_at_create;
    if (
      Number(reward.cost_cents) > 0 &&
      locAtCreate != null &&
      reward.scope !== "any" &&
      (reward.criteria_type === "finish_book" || (reward.criteria_type === "total_pages" && mode === "reach")) &&
      maxLoc <= Number(locAtCreate)
    ) {
      continue;
    }

    const note =
      reward.criteria_type === "daily_streak"
        ? "Daily-streak unlock"
        : reward.scope === "any"
          ? "Read-any-book unlock"
          : reward.criteria_type === "finish_book"
            ? "Finish-book unlock"
            : mode === "read"
              ? "Read-pages unlock"
              : "Reach-page unlock";
    const claimed = await spendAndUnlock(reward, note);
    if (claimed) {
      try {
        const parent = await db`
          SELECT u.email FROM users u
          JOIN households h ON h.parent_user_id = u.id
          WHERE h.id = ${reward.household_id}::uuid
          LIMIT 1
        `;
        const to = (parent[0] as { email?: string } | undefined)?.email;
        if (to) {
          await sendEmail({
            to,
            subject: "LitLoot: a reward unlocked",
            text: "A reward unlocked for one of your kids.\n\n" + reward.face_value + "\n\nOpen LitLoot to see the code."
          });
        }
      } catch (e) {
        console.error("unlock email failed", e);
      }
    }
    if (!claimed) continue;
    await queueRelease(reward, childId);
    unlocked.push({ id: reward.id, face_value: reward.face_value });
  }
  if (unlocked.length > 0) {
    try {
      revalidatePath("/parent/reward/new");
      revalidatePath("/parent");
    } catch (err) {
      console.error("revalidatePath after unlock failed", err instanceof Error ? err.message : err);
    }
  }
  return unlocked;
}

/** Recheck every active reward for a household. Heals rewards that already met their goal. */
export async function recheckHousehold(householdId: string) {
  const db = sql();
  const kids = await db`
    SELECT id FROM children WHERE household_id = ${householdId}::uuid
  `;
  for (const kid of kids as { id: string }[]) {
    const books = await db`
      SELECT book_id FROM progress WHERE child_id = ${kid.id}::uuid
    `;
    for (const book of books as { book_id: string }[]) {
      await checkUnlocks(kid.id, book.book_id);
    }
  }
}

/** @deprecated use checkUnlocks */
export const checkFinishBookUnlocks = checkUnlocks;

/** Spend newly available balance against shortfalls and create gift cards. */
export async function releaseAwaitingFunds(householdId: string) {
  const db = sql();
  if (await isHouseholdFrozen(householdId)) return;
  const waiting = await db`
    SELECT r.id, r.child_id, r.cost_cents, r.shortfall_cents, r.criteria_json, r.face_value,
           rr.id AS release_id
    FROM rewards r
    JOIN reward_releases rr ON rr.reward_id = r.id
    WHERE r.household_id = ${householdId}::uuid
      AND r.status = 'unlocked'
      AND r.shortfall_cents > 0
      AND rr.status = 'awaiting_funds'
    ORDER BY r.unlocked_at ASC
  `;
  for (const row of waiting as {
    id: string;
    child_id: string;
    cost_cents: number;
    shortfall_cents: number;
    criteria_json: unknown;
    face_value: string;
    release_id: string;
  }[]) {
    const short = Number(row.shortfall_cents);
    const claimed = await db`
      UPDATE reward_releases
      SET status = 'ordering'
      WHERE id = ${row.release_id}::uuid AND status = 'awaiting_funds'
      RETURNING id
    `;
    if (!claimed[0]) continue;
    const debit = await db`
      UPDATE households
      SET pot_available_cents = pot_available_cents - ${short}
      WHERE id = ${householdId}::uuid AND pot_available_cents >= ${short}
      RETURNING id
    `;
    if (!debit[0]) {
      await db`
        UPDATE reward_releases SET status = 'awaiting_funds' WHERE id = ${row.release_id}::uuid
      `;
      continue;
    }
    await db`
      INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
      VALUES (${householdId}::uuid, 'spend', ${short}, ${row.id}::uuid, 'Cover shortfall')
    `;
    await db`
      UPDATE rewards SET shortfall_cents = 0 WHERE id = ${row.id}::uuid
    `;
    const json = typeof row.criteria_json === "string"
      ? JSON.parse(row.criteria_json || "{}")
      : (row.criteria_json as Record<string, unknown>) || {};
    const productId = json.tremendous_product_id as string | undefined;
    const amount = Number(json.tremendous_amount || 0) || Math.max(1, Number(row.cost_cents || 0) / 100 || 5);
    if (!productId) {
      await db`
        UPDATE reward_releases
        SET status = 'failed', identifier = 'needs_product'
        WHERE id = ${row.release_id}::uuid
      `;
      continue;
    }
    const recipient = await recipientForChild(String(row.child_id));
    if (!emailOk(recipient.email)) {
      await db`
        UPDATE reward_releases
        SET status = 'failed', identifier = 'needs_email'
        WHERE id = ${row.release_id}::uuid
      `;
      continue;
    }
    let link: string | null = null;
    try {
      link = await createTremendousLink({
        amount,
        productId,
        recipientName: recipient.name,
        recipientEmail: recipient.email,
        externalId: `reward-${row.id}`
      });
    } catch (e) {
      console.error("Tremendous threw after funding", row.id, e);
      await db`
        UPDATE reward_releases SET status = 'awaiting_funds' WHERE id = ${row.release_id}::uuid
      `;
      await db`
        UPDATE households
        SET pot_available_cents = pot_available_cents + ${short}
        WHERE id = ${householdId}::uuid
      `;
      await db`
        INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
        VALUES (${householdId}::uuid, 'adjust', ${short}, ${row.id}::uuid, 'Refund shortfall after order failure')
      `;
      await db`UPDATE rewards SET shortfall_cents = ${short} WHERE id = ${row.id}::uuid`;
      continue;
    }
    if (!link) {
      link = await getTremendousOrderLink(`reward-${row.id}`);
    }
    if (link) {
      await db`
        UPDATE reward_releases
        SET status = 'pending', code = ${link}
        WHERE id = ${row.release_id}::uuid
      `;
    } else {
      console.error("Tremendous order failed after funding", row.id);
      await db`
        UPDATE reward_releases SET status = 'awaiting_funds' WHERE id = ${row.release_id}::uuid
      `;
      await db`
        UPDATE households
        SET pot_available_cents = pot_available_cents + ${short}
        WHERE id = ${householdId}::uuid
      `;
      await db`
        INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
        VALUES (${householdId}::uuid, 'adjust', ${short}, ${row.id}::uuid, 'Refund shortfall after order failure')
      `;
      await db`UPDATE rewards SET shortfall_cents = ${short} WHERE id = ${row.id}::uuid`;
    }
  }
}
