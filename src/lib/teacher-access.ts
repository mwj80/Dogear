import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { ensureUser } from "./ensure-user";
import { clerkIdentity } from "./clerk-identity";
import { isUuid } from "./ids";

/** True only for an existing account that already has a household and owns a class. */
export async function isLegacyDual(userId: string) {
  const rows = await sql()`
    SELECT 1
    FROM households h
    WHERE h.parent_user_id = ${userId}::uuid
      AND EXISTS (
        SELECT 1 FROM classes c WHERE c.teacher_user_id = ${userId}::uuid
      )
    LIMIT 1
  `;
  return Boolean(rows[0]);
}

/** Teacher, or a grandfathered dual account. Never creates a household. */
export async function requireTeacher() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const u = await ensureUser({ clerkUserId: userId, email, verified });
  const dual = await isLegacyDual(u.id);
  if (!u.is_teacher && !dual) {
    if (u.is_parent) redirect("/parent");
    redirect("/role");
  }
  const hh = await sql()`
    SELECT id FROM households WHERE parent_user_id = ${u.id}::uuid LIMIT 1
  `;
  return {
    user_id: u.id,
    household_id: (hh[0] as { id?: string } | undefined)?.id,
    is_parent: u.is_parent,
    dual
  };
}

/** Signed-in teacher, without creating a parent household. */
export async function teacherUser() {
  const teacher = await requireTeacher();
  return { ...teacher, id: teacher.user_id };
}

/** Kid only if enrolled in a class this teacher owns. Never looks up a child by id alone. */
export async function enrolledKid(teacherUserId: string, childId: string) {
  if (!isUuid(childId)) return null;
  const rows = await sql()`
    SELECT c.id, c.display_name, c.daily_goal_pages
    FROM children c
    WHERE c.id = ${childId}::uuid
      AND EXISTS (
        SELECT 1
        FROM enrollments e
        JOIN classes cl ON cl.id = e.class_id
        WHERE e.child_id = c.id
          AND cl.teacher_user_id = ${teacherUserId}::uuid
      )
    LIMIT 1
  `;
  return (rows[0] as
    | { id: string; display_name: string; daily_goal_pages: number }
    | undefined) ?? null;
}
