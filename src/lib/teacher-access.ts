import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "./db";
import { ensureUser } from "./ensure-user";
import { clerkIdentity } from "./clerk-identity";
import { isUuid } from "./ids";

/** Signed-in user, without creating a parent household. */
export async function teacherUser() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  return ensureUser({ clerkUserId: userId, email, verified });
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
