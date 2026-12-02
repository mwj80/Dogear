"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureUser } from "@/lib/ensure-user";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";

export async function setRole(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();

  const role = String(formData.get("role") ?? "");
  const wantParent = role === "parent" || role === "both";
  const wantTeacher = role === "teacher" || role === "both";

  const u = await ensureUser({ clerkUserId: userId, email, verified });
  const db = sql();
  const owns = await db`SELECT 1 FROM classes WHERE teacher_user_id = ${u.id}::uuid LIMIT 1`;
  const keepTeacher = wantTeacher || Boolean(owns[0]);

  await db`
    UPDATE users
    SET is_parent = ${wantParent}, is_teacher = ${keepTeacher}
    WHERE id = ${u.id}::uuid
  `;

  if (wantParent) {
    await ensureHousehold({ clerkUserId: userId, email, verified });
  }

  if (wantTeacher && !wantParent) {
    redirect("/teacher");
  }
  if (wantParent && !wantTeacher) {
    redirect("/parent");
  }
  // Both: land on parent, with teacher link available
  redirect("/parent");
}
