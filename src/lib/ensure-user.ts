import { redirect } from "next/navigation";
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

  // P259: users.email is unique too (users_email_key). An unverified sign-in whose email already belongs to
  // another LitLoot account used to throw here on every page. Now the insert skips any conflict; the
  // other account is never linked, merged or changed.
  const created = await db`
    INSERT INTO users (email, clerk_user_id, is_parent, is_teacher)
    VALUES (${email}, ${opts.clerkUserId}, false, false)
    ON CONFLICT DO NOTHING
    RETURNING id, is_parent, is_teacher
  `;
  if (created[0]) return created[0] as { id: string; is_parent: boolean; is_teacher: boolean };

  // The same Clerk user was saved at the same moment (two tabs): use that row.
  const again = await db`
    SELECT id, is_parent, is_teacher
    FROM users
    WHERE clerk_user_id = ${opts.clerkUserId}
    LIMIT 1
  `;
  if (again[0]) return again[0] as { id: string; is_parent: boolean; is_teacher: boolean };

  // The email is another account's: explain instead of an error page.
  redirect("/email-in-use");
}
