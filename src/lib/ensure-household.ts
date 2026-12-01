import { randomInt } from "crypto";
import { sql } from "./db";
import { ensureSchema } from "./ensure-schema";

function familyCode() {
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
  const db = sql();

  const found = await db`
    SELECT u.id AS user_id, h.id AS household_id, h.pot_available_cents
    FROM users u
    JOIN households h ON h.parent_user_id = u.id
    WHERE u.clerk_user_id = ${opts.clerkUserId}
    LIMIT 1
  `;

  if (found[0]) {
    await db`
      UPDATE households
      SET family_code = ${familyCode()}
      WHERE id = ${(found[0] as { household_id: string }).household_id}::uuid
        AND family_code IS NULL
    `;
    return found[0] as {
      user_id: string;
      household_id: string;
      pot_available_cents: number;
    };
  }

  const email = opts.email.toLowerCase();
  const byEmail = opts.verified
    ? await db`SELECT id FROM users WHERE lower(email) = ${email} LIMIT 1`
    : [];
  let userId: string;
  if (opts.verified && byEmail[0]) {
    userId = (byEmail[0] as { id: string }).id;
    await db`
      UPDATE users SET clerk_user_id = ${opts.clerkUserId}
      WHERE id = ${userId}::uuid
    `;
  } else {
    const userRows = await db`
      INSERT INTO users (email, clerk_user_id, is_parent)
      VALUES (${email}, ${opts.clerkUserId}, true)
      ON CONFLICT (clerk_user_id) DO UPDATE SET email = EXCLUDED.email
      RETURNING id
    `;
    userId = userRows[0].id as string;
  }

  const householdRows = await db`
    SELECT id AS household_id, pot_available_cents
    FROM households
    WHERE parent_user_id = ${userId}::uuid
    LIMIT 1
  `;

  if (householdRows[0]) {
    return {
      user_id: userId,
      household_id: householdRows[0].household_id as string,
      pot_available_cents: householdRows[0].pot_available_cents as number
    };
  }

  const created = await db`
    INSERT INTO households (parent_user_id, family_code)
    VALUES (${userId}::uuid, ${familyCode()})
    RETURNING id AS household_id, pot_available_cents
  `;

  return {
    user_id: userId,
    household_id: created[0].household_id as string,
    pot_available_cents: created[0].pot_available_cents as number
  };
}
