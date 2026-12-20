"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { endClassBooksForClasses } from "@/lib/assignment-books";
import { isUuid } from "@/lib/ids";

/**
 * P347: a parent takes one of their own kids out of a class. Until now only the class's teacher could end an
 * enrollment, so a kid who joined a class by code (a wrong code, a stranger's code, a class the family no longer
 * wants) stayed visible to that teacher (name and reading progress) with no way for the parent to stop it.
 *
 * Only the signed-in parent's own household is used (from their session, never the form): the enrollment is removed
 * only when the kid belongs to that household. The class's copies of books leave that kid's shelf (family-owned
 * books stay), exactly as when a teacher removes a student (P238). Reading progress, rewards and money are not
 * touched. Repeating it, or a made-up id, changes nothing. No class data is read back: the answer only names the kid.
 */
export async function leaveClass(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });

  const classId = String(formData.get("class_id") ?? "");
  const childId = String(formData.get("child_id") ?? "");
  if (!isUuid(classId) || !isUuid(childId)) redirect("/parent/classes?left=bad");

  const db = sql();
  const removed = await db`
    DELETE FROM enrollments e
    USING children c
    WHERE e.class_id = ${classId}::uuid
      AND e.child_id = ${childId}::uuid
      AND c.id = e.child_id
      AND c.household_id = ${household.household_id}::uuid
    RETURNING e.child_id::text AS child_id
  `;
  if (!removed[0]) redirect("/parent/classes?left=none");

  // P571: also tidy the kids still in the class (it may have dropped below 3 families).
  await endClassBooksForClasses([classId], [childId]);
  revalidatePath("/parent");
  revalidatePath("/parent/classes");
  revalidatePath("/teacher");
  revalidatePath("/kid", "layout");
  redirect(`/parent/classes?left=ok&kid=${childId}`);
}
