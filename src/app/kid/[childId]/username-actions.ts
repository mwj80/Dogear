"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isUuid } from "@/lib/ids";
import { readKidSession } from "@/lib/kid-auth";
import { applyUsernameChange } from "@/lib/username";

/** P143: a teen with no family yet may change their own username (own session only), under the same
 *  rules, 3-per-30-days limit and 30-day hold as a parent change. Once linked, only a parent or an
 *  admin can change it (the statement requires household_id IS NULL). */
export async function changeMyUsername(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  const raw = String(formData.get("username") ?? "");
  if (!isUuid(childId)) redirect("/kid/sign-in");
  const session = await readKidSession();
  if (session !== childId) redirect(`/kid/sign-in?next=${encodeURIComponent(`/kid/${childId}`)}`);
  await ensureSchema();
  const db = sql();
  const rows = await db`
    SELECT display_name, username, household_id FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  const kid = rows[0] as { display_name: string; username: string | null; household_id: string | null } | undefined;
  if (!kid) redirect("/kid/sign-in");
  if (kid.household_id) redirect(`/kid/${childId}?uname=linked`);
  if (!kid.username) redirect(`/kid/${childId}`);

  const result = await applyUsernameChange({
    db,
    childId,
    raw,
    displayName: kid.display_name,
    current: kid.username,
    changedBy: `kid:${childId}`,
    owner: "unlinked",
    probeBy: `kid:${childId}`
  });
  if (!result.ok) redirect(`/kid/${childId}?uname=${result.error}`);
  revalidatePath(`/kid/${childId}`);
  redirect(`/kid/${childId}?uname=changed`);
}
