"use server";

import { auth, clerkClient } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";

export async function deleteAccount() {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const db = sql();
  const user = await db`
    SELECT u.id FROM users u WHERE u.clerk_user_id = ${userId} LIMIT 1
  `;
  const row = user[0] as { id: string } | undefined;
  if (row) {
    // Cascades to household, children, progress, rewards, ledger, etc.
    await db`DELETE FROM users WHERE id = ${row.id}::uuid`;
  }

  try {
    const client = await clerkClient();
    await client.users.deleteUser(userId);
  } catch (err) {
    console.error("Clerk user delete failed", err);
  }

  redirect("/sign-in");
}
