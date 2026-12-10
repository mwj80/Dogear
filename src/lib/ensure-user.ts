import { redirect } from "next/navigation";
import { clerkClient } from "@clerk/nextjs/server";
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
    SELECT id, is_parent, is_teacher, email
    FROM users
    WHERE clerk_user_id = ${opts.clerkUserId}
    LIMIT 1
  `;
  if (byClerk[0]) {
    // P267: keep our copy of the email in step with the account's current VERIFIED primary email, so an address the
    // parent has moved away from no longer points at their account. Only this user's own row is written, and only
    // when no other row holds that email (accounts are never merged; a clash just leaves the row as it was).
    const own = byClerk[0] as { id: string; is_parent: boolean; is_teacher: boolean; email?: string | null };
    if (opts.verified && email && !email.endsWith("@users.invalid") && (own.email ?? "").toLowerCase() !== email) {
      try {
        await db`
          UPDATE users SET email = ${email}
          WHERE id = ${own.id}::uuid AND clerk_user_id = ${opts.clerkUserId}
            AND NOT EXISTS (SELECT 1 FROM users o WHERE lower(o.email) = ${email} AND o.id <> ${own.id}::uuid)
        `;
      } catch (e) {
        console.error("email sync skipped", e instanceof Error ? e.message : e);
      }
    }
    return { id: own.id, is_parent: own.is_parent, is_teacher: own.is_teacher };
  }

  const byEmail = opts.verified
    ? await db`
        SELECT id, is_parent, is_teacher, clerk_user_id
        FROM users
        WHERE lower(email) = ${email}
        LIMIT 1
      `
    : [];
  // P267: a verified email that matches another account's row moves that row to this sign-in ONLY when the row's
  // own Clerk user no longer exists (or it never had one). That is the case for the M5 move to the production Clerk
  // instance (every Clerk id changes) and for a parent whose Clerk user was deleted and made again. If the original
  // Clerk user still exists, the email is just an old address of theirs: nothing is linked (see /email-in-use). If
  // Clerk can't be asked, nothing is linked either.
  const match = byEmail[0] as { id: string; is_parent: boolean; is_teacher: boolean; clerk_user_id: string | null } | undefined;
  if (opts.verified && match && (await clerkUserGone(match.clerk_user_id))) {
    const moved = await db`
      UPDATE users SET clerk_user_id = ${opts.clerkUserId}
      WHERE id = ${match.id}::uuid AND clerk_user_id IS NOT DISTINCT FROM ${match.clerk_user_id}
      RETURNING id
    `;
    if (moved[0]) return { id: match.id, is_parent: match.is_parent, is_teacher: match.is_teacher };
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

/** P267: true only when Clerk says this user does not exist (404), or the row has no Clerk user. Any other answer
 *  (the user exists, or Clerk can't be reached) is false, so nothing is relinked on doubt. */
async function clerkUserGone(clerkUserId: string | null): Promise<boolean> {
  if (!clerkUserId) return true;
  try {
    const client = await clerkClient();
    await client.users.getUser(clerkUserId);
    return false;
  } catch (e) {
    const err = e as { status?: number; errors?: { code?: string }[] };
    return err?.status === 404 || !!err?.errors?.some((x) => x?.code === "resource_not_found");
  }
}
