"use server";

import { auth, clerkClient } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export async function deleteAccount(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") {
    redirect("/parent/delete?error=confirm");
  }

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  const pot = Number(household.pot_available_cents ?? 0);
  const openRows = await db`
    SELECT count(*)::int AS n
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${household.household_id}::uuid
      AND (
        rr.status IN ('pending', 'awaiting_funds', 'ordering')
        OR (rr.status = 'unmatched' AND rr.code IS NOT NULL AND rr.code <> '')
      )
  `;
  const open = Number((openRows[0] as { n?: number } | undefined)?.n ?? 0);
  if (pot > 0 || open > 0) {
    redirect(`/parent/delete?error=balance&pot=${pot}&cards=${open}`);
  }

  const user = await db`
    SELECT u.id FROM users u WHERE u.clerk_user_id = ${userId} LIMIT 1
  `;
  const row = user[0] as { id: string } | undefined;
  if (row) {
    // Cascades to household, children, progress, rewards, ledger, etc.
    await db`DELETE FROM users WHERE id = ${row.id}::uuid`;
  }

  let clerkOk = false;
  try {
    const client = await clerkClient();
    await client.users.deleteUser(userId);
    clerkOk = true;
  } catch (err) {
    console.error("Clerk user delete failed", err);
    try {
      const client = await clerkClient();
      await client.users.deleteUser(userId);
      clerkOk = true;
    } catch (err2) {
      console.error("Clerk user delete retry failed", err2);
    }
  }
  if (!clerkOk) {
    redirect("/parent/delete?error=clerk");
  }
  redirect("/sign-in");
}
