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
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  const role = String(formData.get("role") ?? "");
  if (role !== "parent" && role !== "teacher") throw new Error("Choose parent or teacher");

  const u = await ensureUser({ clerkUserId: userId, email, verified });
  if (await isLegacyDual(u.id)) redirect("/parent");
  // P158: a teacher account goes to the teacher dashboard first (matches the home page).
  if (u.is_teacher) redirect("/teacher");
  if (u.is_parent) redirect("/parent");

  const db = sql();
  if (role === "parent") {
    await db`
      UPDATE users SET is_parent = true, is_teacher = false
      WHERE id = ${u.id}::uuid
    `;
    await ensureHousehold({ clerkUserId: userId, email, verified });
    redirect("/parent");
  }

  await db`
    UPDATE users SET is_teacher = true, is_parent = false
    WHERE id = ${u.id}::uuid
  `;
  redirect("/teacher");
}
