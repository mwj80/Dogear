import { randomInt } from "crypto";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { ensureSchema } from "./ensure-schema";
import { ensureUser } from "./ensure-user";
import { isLegacyDual } from "./teacher-access";
import { FREE_FAMILY_BOOKS } from "./book-pricing";

/** P258: also used when a parent asks for a new family code. */
export function familyCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += alphabet[randomInt(alphabet.length)];
  return code;
}

export async function ensureHousehold(opts: {
  clerkUserId: string;
  email: string;
  verified?: boolean;
}) {
  await ensureSchema();
  const user = await ensureUser(opts);
  const dual = await isLegacyDual(user.id);
  if (!user.is_parent && !dual) {
    if (user.is_teacher) redirect("/teacher");
    redirect("/role");
  }

  const db = sql();
  const found = await db`
    SELECT id AS household_id, pot_available_cents
    FROM households
    WHERE parent_user_id = ${user.id}::uuid
    LIMIT 1
  `;

  if (found[0]) {
    await db`
      UPDATE households
      SET family_code = ${familyCode()}
      WHERE id = ${(found[0] as { household_id: string }).household_id}::uuid
        AND family_code IS NULL
    `;
    return {
      user_id: user.id,
      household_id: (found[0] as { household_id: string }).household_id,
      pot_available_cents: (found[0] as { pot_available_cents: number }).pot_available_cents
    };
  }

  // P250: two first requests at once (two tabs, a double-click) used to make two households for one parent. The unique
  // index households_parent_user_unique lets only one insert win; the other reads the winner's row.
  let created: Record<string, unknown>[];
  let madeNow = false;
  try {
    created = (await db`
      INSERT INTO households (parent_user_id, family_code)
      VALUES (${user.id}::uuid, ${familyCode()})
      ON CONFLICT (parent_user_id) DO NOTHING
      RETURNING id AS household_id, pot_available_cents
    `) as Record<string, unknown>[];
    madeNow = Boolean(created[0]);
  } catch (e) {
    // 42P10: this database has no unique index on parent_user_id (it could not be built); insert as before.
    if ((e as { code?: string } | null)?.code !== "42P10") throw e;
    created = (await db`
      INSERT INTO households (parent_user_id, family_code)
      VALUES (${user.id}::uuid, ${familyCode()})
      RETURNING id AS household_id, pot_available_cents
    `) as Record<string, unknown>[];
    madeNow = Boolean(created[0]);
  }
  if (!created[0]) {
    created = (await db`
      SELECT id AS household_id, pot_available_cents
      FROM households
      WHERE parent_user_id = ${user.id}::uuid
      LIMIT 1
    `) as Record<string, unknown>[];
  }
  if (!created[0]) throw new Error("Could not set up the family account");
  // P551 (Matt, Dec 15; LIT-105b): a family deleted earlier under this same verified email had its free-book count
  // archived (parent/delete). The new family starts with those free books already used. Only for the household made
  // just now; a failed read never blocks sign-up.
  const email = opts.email.trim().toLowerCase();
  if (madeNow && opts.verified && email && !email.endsWith("@users.invalid")) {
    try {
      await db`
        UPDATE households h
        SET free_books_used = LEAST(${FREE_FAMILY_BOOKS}::int, GREATEST(h.free_books_used, prior.used))
        FROM (
          SELECT max((a.record->>'free_books_used')::int) AS used
          FROM money_records_archive a
          WHERE a.source = 'household' AND lower(a.user_email) = ${email}
            AND jsonb_typeof(a.record->'free_books_used') = 'number'
        ) prior
        WHERE h.id = ${created[0].household_id as string}::uuid AND prior.used IS NOT NULL
      `;
    } catch (e) {
      console.error("free books carry-over read failed", e instanceof Error ? e.message : e);
    }
  }

  return {
    user_id: user.id,
    household_id: created[0].household_id as string,
    pot_available_cents: created[0].pot_available_cents as number
  };
}
