"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { hashPin } from "@/lib/kid-auth";
import { USERNAME_MESSAGES, isUniqueViolation, normalizeUsername, usernameProblem } from "@/lib/username";

export async function setKidPin(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const childId = String(formData.get("child_id") ?? "");
  const pin = String(formData.get("pin") ?? "").trim();
  if (!childId || !/^\d{4}$/.test(pin)) fail("/parent/kid/new", "PIN must be 4 digits");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const rows = await db`
    SELECT display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const name = String((rows[0] as { display_name: string } | undefined)?.display_name ?? "");
  if (!name) throw new Error("Kid not found");

  await db`
    UPDATE children
    SET pin_hash = ${hashPin(pin)}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
  `;

  revalidatePath("/parent/kid/new");
  redirect(`/parent/kid/new?pin=set&name=${encodeURIComponent(name)}`);
}

/** P136: a parent picks a username for a kid who doesn't have one yet (kids added before usernames).
 *  Same rules as everywhere (format, reserved, rude words, not the kid's real name, unique). Only sets
 *  it while the kid has none, so a second tab or a double-click can't change it. From then on the kid
 *  signs in with username + PIN; the family-code sign-in stops working for that kid. */
export async function setKidUsername(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const childId = String(formData.get("child_id") ?? "");
  const raw = String(formData.get("username") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(childId)) fail("/parent/kid/new", "Kid not found");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const rows = await db`
    SELECT display_name, username FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const kid = rows[0] as { display_name: string; username: string | null } | undefined;
  if (!kid) fail("/parent/kid/new", "Kid not found");
  if (kid.username) fail("/parent/kid/new", `${kid.display_name} already has a username.`);

  const problem = usernameProblem(raw, kid.display_name);
  if (problem) fail("/parent/kid/new", USERNAME_MESSAGES[problem]);
  const username = normalizeUsername(raw);

  let updated: Record<string, unknown>[];
  try {
    updated = await db`
      UPDATE children SET username = ${username}
      WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid AND username IS NULL
      RETURNING id
    `;
  } catch (e) {
    if (isUniqueViolation(e)) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
    throw e;
  }
  if (!updated[0]) fail("/parent/kid/new", `${kid.display_name} already has a username.`);

  revalidatePath("/parent/kid/new");
  revalidatePath("/parent");
  redirect(`/parent/kid/new?uname=set&name=${encodeURIComponent(kid.display_name)}`);
}
