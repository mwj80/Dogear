import { auth, currentUser } from "@clerk/nextjs/server";
import { sql } from "./db";

const ADMIN_EMAILS = new Set([
  "admin@litloot.net",
  "mwj80@yahoo.com"
]);

export async function isAdmin(): Promise<boolean> {
  const { userId } = await auth();
  if (!userId) return false;

  const user = await currentUser();
  const email = user?.primaryEmailAddress?.emailAddress?.toLowerCase() ?? "";
  const db = sql();

  const rows = await db`
    SELECT is_admin, email FROM users WHERE clerk_user_id = ${userId} LIMIT 1
  `;
  const row = rows[0] as { is_admin?: boolean; email?: string } | undefined;

  const flagged = Boolean(row?.is_admin);
  const allowlisted = ADMIN_EMAILS.has(email) || ADMIN_EMAILS.has((row?.email ?? "").toLowerCase());

  // Grant the flag for allowlisted accounts so it sticks
  if (allowlisted && !flagged) {
    await db`
      UPDATE users SET is_admin = true
      WHERE clerk_user_id = ${userId}
    `;
  }

  return flagged || allowlisted;
}

export async function requireAdmin() {
  const ok = await isAdmin();
  if (!ok) {
    const err = new Error("Admin only");
    (err as { status?: number }).status = 403;
    throw err;
  }
}
