import { sql } from "./db";
import { ensureSchema } from "./ensure-schema";

export async function ensureUser(opts: {
  clerkUserId: string;
  email: string;
  verified?: boolean;
}) {
  await ensureSchema();
  const db = sql();
  const email = opts.email.toLowerCase();

  const byClerk = await db`
    SELECT id, is_parent, is_teacher
    FROM users
    WHERE clerk_user_id = ${opts.clerkUserId}
    LIMIT 1
  `;
  if (byClerk[0]) {
    return byClerk[0] as { id: string; is_parent: boolean; is_teacher: boolean };
  }

  const byEmail = opts.verified
    ? await db`
        SELECT id, is_parent, is_teacher
        FROM users
        WHERE lower(email) = ${email}
        LIMIT 1
      `
    : [];
  if (opts.verified && byEmail[0]) {
    await db`
      UPDATE users SET clerk_user_id = ${opts.clerkUserId}
      WHERE id = ${(byEmail[0] as { id: string }).id}::uuid
    `;
    return byEmail[0] as { id: string; is_parent: boolean; is_teacher: boolean };
  }

  const created = await db`
    INSERT INTO users (email, clerk_user_id, is_parent, is_teacher)
    VALUES (${email}, ${opts.clerkUserId}, false, false)
    ON CONFLICT (clerk_user_id) DO UPDATE SET email = EXCLUDED.email
    RETURNING id, is_parent, is_teacher
  `;
  return created[0] as { id: string; is_parent: boolean; is_teacher: boolean };
}
