"use server";

import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureUser } from "@/lib/ensure-user";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isLegacyDual } from "@/lib/teacher-access";

export async function setRole(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const role = String(formData.get("role") ?? "");
  // P337: no choice (or a made-up one) shows the choice page again instead of an error page.
  if (role !== "parent" && role !== "teacher") redirect("/role");

  const u = await ensureUser({ clerkUserId: userId, email, verified });
  if (await isLegacyDual(u.id)) redirect("/parent");
  // P158: a teacher account goes to the teacher dashboard first (matches the home page).
  if (u.is_teacher) redirect("/teacher");
  if (u.is_parent) redirect("/parent");

  const db = sql();
  // P224: the role is set only while the account has none, in the same statement that checks it. Two choices sent at
  // the same moment (parent and teacher) both passed the check above and the second overwrote the first, leaving a
  // teacher account that also had a family. The one that lost goes where the stored role says.
  const set = await db`
    UPDATE users
    SET is_parent = ${role === "parent"}, is_teacher = ${role === "teacher"}
    WHERE id = ${u.id}::uuid AND NOT COALESCE(is_parent, false) AND NOT COALESCE(is_teacher, false)
    RETURNING id
  `;
  if (!set[0]) {
    const now = await db`SELECT COALESCE(is_teacher, false) AS is_teacher FROM users WHERE id = ${u.id}::uuid LIMIT 1`;
    redirect((now[0] as { is_teacher?: boolean } | undefined)?.is_teacher ? "/teacher" : "/parent");
  }
  if (role === "parent") {
    await ensureHousehold({ clerkUserId: userId, email, verified });
    redirect("/parent");
  }
  redirect("/teacher");
}
