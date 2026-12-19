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
  // P551 (Matt, Dec 15; LIT-105b): a family deleted earlier under this same verified email had its free-book count
  // archived (parent/delete). The new family starts with those free books already used.
  // P567: the carried-over count is worked out inside the INSERT itself, so the new household is never visible with 0
  // free books used while a separate carry-over UPDATE is still on its way (a concurrent first request could grab free
  // books in that gap).
  const email = opts.email.trim().toLowerCase();
  const carry = Boolean(opts.verified && email && !email.endsWith("@users.invalid"));
  const insertHousehold = async (onConflict: boolean, withCarry: boolean) => {
    if (withCarry) {
      return onConflict
        ? (await db`
      INSERT INTO households (parent_user_id, family_code, free_books_used)
      VALUES (${user.id}::uuid, ${familyCode()}, COALESCE((
              SELECT LEAST(${FREE_FAMILY_BOOKS}::int, GREATEST(0, max((a.record->>'free_books_used')::int)))
              FROM money_records_archive a
              WHERE a.source = 'household' AND lower(a.user_email) = ${email}
                AND jsonb_typeof(a.record->'free_books_used') = 'number'
            ), 0))
      ON CONFLICT (parent_user_id) DO NOTHING
      RETURNING id AS household_id, pot_available_cents
    `) as Record<string, unknown>[]
        : (await db`
      INSERT INTO households (parent_user_id, family_code, free_books_used)
      VALUES (${user.id}::uuid, ${familyCode()}, COALESCE((
              SELECT LEAST(${FREE_FAMILY_BOOKS}::int, GREATEST(0, max((a.record->>'free_books_used')::int)))
              FROM money_records_archive a
              WHERE a.source = 'household' AND lower(a.user_email) = ${email}
                AND jsonb_typeof(a.record->'free_books_used') = 'number'
            ), 0))
      RETURNING id AS household_id, pot_available_cents
    `) as Record<string, unknown>[];
    }
    return onConflict
      ? (await db`
      INSERT INTO households (parent_user_id, family_code, free_books_used)
      VALUES (${user.id}::uuid, ${familyCode()}, 0)
      ON CONFLICT (parent_user_id) DO NOTHING
      RETURNING id AS household_id, pot_available_cents
    `) as Record<string, unknown>[]
      : (await db`
      INSERT INTO households (parent_user_id, family_code, free_books_used)
      VALUES (${user.id}::uuid, ${familyCode()}, 0)
      RETURNING id AS household_id, pot_available_cents
    `) as Record<string, unknown>[];
  };
  let created: Record<string, unknown>[] = [];
  let withCarry = carry;
  for (let attempt = 0; ; attempt++) {
    try {
      created = await insertHousehold(true, withCarry);
      break;
    } catch (e) {
      const code = (e as { code?: string } | null)?.code;
      // 42P10: this database has no unique index on parent_user_id (it could not be built); insert as before.
      if (code === "42P10") {
        try {
          created = await insertHousehold(false, withCarry);
          break;
        } catch (e2) {
          if (!withCarry || attempt > 0) throw e2;
          console.error("free books carry-over read failed", e2 instanceof Error ? e2.message : e2);
          withCarry = false;
          continue;
        }
      }
      // P551: a failed carry-over read never blocks sign-up; make the household without it, as before.
      if (!withCarry || attempt > 0) throw e;
      console.error("free books carry-over read failed", e instanceof Error ? e.message : e);
      withCarry = false;
    }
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

  return {
    user_id: user.id,
    household_id: created[0].household_id as string,
    pot_available_cents: created[0].pot_available_cents as number
  };
}
