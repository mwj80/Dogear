"use server";

import { auth, clerkClient } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { requireTeacher } from "@/lib/teacher-access";
import { endClassBooks } from "@/lib/assignment-books";

/** P330: a teacher deletes their own account inside the app (Apple 5.1.1(v)).
 *  Removes: the sign-in user row, which cascades to their classes (and class codes), assignments and enrollments, and the Clerk user.
 *  Keeps: every kid, family, reading progress row, balance, reward and ledger row. Class copies of books leave the students' shelves
 *  (same as removing a class); reading progress is kept.
 *  Refused: anyone who is not a teacher (requireTeacher redirects), and any account that also has a parent household (money lives there;
 *  that account uses Delete account under the parent Settings, which has the balance and gift-card checks). It takes no id: it can only
 *  ever delete the signed-in user's own account. */
export async function deleteTeacherAccount(formData: FormData) {
  const { userId } = await auth();
  // P376: signed out (for example the session ended in another tab): send them to sign in instead of an error page. Nothing is read or deleted.
  if (!userId) redirect("/sign-in");

  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") redirect("/teacher/delete?error=confirm");

  const teacher = await requireTeacher();
  if (teacher.dual || teacher.household_id) redirect("/teacher/delete?error=parent");

  const db = sql();
  // Students to tidy afterwards: every kid enrolled in any of this teacher's classes (read before the cascade).
  const kidRows = (await db`
    SELECT DISTINCT e.child_id::text AS id
    FROM enrollments e
    JOIN classes c ON c.id = e.class_id
    WHERE c.teacher_user_id = ${teacher.user_id}::uuid
  `) as { id: string }[];
  const kids = kidRows.map((r) => r.id);

  // Only this signed-in user's own row, and only while it has no parent household (checked again here, atomically).
  const gone = await db`
    DELETE FROM users u
    WHERE u.id = ${teacher.user_id}::uuid
      AND u.clerk_user_id = ${userId}
      AND NOT EXISTS (SELECT 1 FROM households h WHERE h.parent_user_id = u.id)
    RETURNING u.id
  `;
  if (!gone[0]) redirect("/teacher/delete?error=parent");

  await endClassBooks(kids);

  let clerkOk = false;
  for (let attempt = 0; attempt < 2 && !clerkOk; attempt++) {
    try {
      const client = await clerkClient();
      await client.users.deleteUser(userId);
      clerkOk = true;
    } catch (err) {
      console.error(attempt === 0 ? "Clerk teacher delete failed" : "Clerk teacher delete retry failed", err);
    }
  }
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  // The LitLoot data is gone already, so a Clerk failure goes to the public page (no sign-in needed), not back here.
  if (!clerkOk) redirect("/delete-account?error=clerk");
  // P331: the browser still holds the deleted account's sign-in for a moment, and /sign-in would bounce it into /parent (an
  // error page). /account-deleted ends that sign-in and says the account is gone.
  redirect("/account-deleted");
}
