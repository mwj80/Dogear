"use server";

import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { assertKidAccess, clearKidSession } from "@/lib/kid-auth";
import { isUuid } from "@/lib/ids";

export async function deleteTeenAccount(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  if (!isUuid(childId)) redirect("/kid/sign-in");
  await assertKidAccess(childId);

  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") {
    redirect(`/kid/${childId}/delete?error=confirm`);
  }

  const db = sql();
  const rows = await db`
    SELECT household_id FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  const kid = rows[0] as { household_id: string | null } | undefined;
  if (!kid || kid.household_id) redirect(`/kid/${childId}`);

  const deleted = await db`
    DELETE FROM children
    WHERE id = ${childId}::uuid AND household_id IS NULL
    RETURNING id
  `;
  if (!deleted[0]) redirect(`/kid/${childId}`);

  await clearKidSession();
  // P261: through /signed-out, which removes the books stored in this browser.
  redirect("/signed-out?to=kid");
}
