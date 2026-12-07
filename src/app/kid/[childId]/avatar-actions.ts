"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isUuid } from "@/lib/ids";
import { readKidSession } from "@/lib/kid-auth";
import { isAvatarKey } from "@/lib/avatars";

/** P141: a kid picks their own avatar from the built-in set (own kid session only). */
export async function setMyAvatar(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  const avatar = String(formData.get("avatar") ?? "");
  if (!isUuid(childId)) redirect("/kid/sign-in");
  const session = await readKidSession();
  if (session !== childId) redirect(`/kid/sign-in?next=${encodeURIComponent(`/kid/${childId}`)}`);
  if (!isAvatarKey(avatar)) redirect(`/kid/${childId}`);
  await ensureSchema();
  await sql()`UPDATE children SET avatar = ${avatar} WHERE id = ${childId}::uuid`;
  revalidatePath(`/kid/${childId}`);
  redirect(`/kid/${childId}?avatar=saved`);
}
