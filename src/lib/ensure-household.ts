import { randomInt } from "crypto";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { ensureSchema } from "./ensure-schema";
import { ensureUser } from "./ensure-user";
import { isLegacyDual } from "./teacher-access";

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

  const created = await db`
    INSERT INTO households (parent_user_id, family_code)
    VALUES (${user.id}::uuid, ${familyCode()})
    RETURNING id AS household_id, pot_available_cents
  `;

  return {
    user_id: user.id,
    household_id: created[0].household_id as string,
    pot_available_cents: created[0].pot_available_cents as number
  };
}
