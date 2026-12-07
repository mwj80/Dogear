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
import { isAvatarKey } from "@/lib/avatars";
import { USERNAME_MESSAGES, isUniqueViolation, normalizeUsername, usernameHeld, usernameProblem } from "@/lib/username";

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
  if (await usernameHeld(db, username, childId)) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);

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

const MAX_USERNAME_CHANGES = 3; // per kid per 30 days
const USERNAME_HOLD_DAYS = 30;

/** P140: a parent changes a kid's username (same rules as picking one). One statement does everything:
 *  it only fires if the username is still the one the parent saw and fewer than 3 changes happened in the
 *  last 30 days, moves the name (the unique index refuses a taken one and undoes the whole statement),
 *  holds the old name for 30 days and logs the change. Two simultaneous changes can't both win. */
export async function changeKidUsername(formData: FormData) {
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
  if (!kid.username) fail("/parent/kid/new", `${kid.display_name} has no username yet. Pick one first.`);
  const current = kid.username.toLowerCase();

  const problem = usernameProblem(raw, kid.display_name);
  if (problem) fail("/parent/kid/new", USERNAME_MESSAGES[problem]);
  const next = normalizeUsername(raw);
  if (next === current) fail("/parent/kid/new", `That is already ${kid.display_name}'s username.`);
  const taken = await db`SELECT 1 FROM children WHERE lower(username) = ${next} LIMIT 1`;
  if (taken[0] || (await usernameHeld(db, next, childId))) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);

  let changed: Record<string, unknown>[];
  try {
    changed = await db`
      WITH upd AS (
        UPDATE children SET username = ${next}
        WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
          AND lower(username) = ${current}
          AND (SELECT count(*) FROM username_changes
               WHERE child_id = ${childId}::uuid AND created_at > now() - make_interval(days => ${USERNAME_HOLD_DAYS})) < ${MAX_USERNAME_CHANGES}
        RETURNING id
      ), hold AS (
        INSERT INTO username_holds (username, child_id, held_until)
        SELECT ${current}::text, id, now() + make_interval(days => ${USERNAME_HOLD_DAYS}) FROM upd
      ), logged AS (
        INSERT INTO username_changes (child_id, old_username, new_username, changed_by)
        SELECT id, ${current}::text, ${next}::text, ${userId}::text FROM upd
      )
      SELECT id::text AS id FROM upd
    `;
  } catch (e) {
    if (isUniqueViolation(e)) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
    throw e;
  }
  if (!changed[0]) {
    const n = await db`
      SELECT count(*)::int AS n FROM username_changes
      WHERE child_id = ${childId}::uuid AND created_at > now() - make_interval(days => ${USERNAME_HOLD_DAYS})
    `;
    if (Number((n[0] as { n: number }).n) >= MAX_USERNAME_CHANGES) {
      fail("/parent/kid/new", `${kid.display_name}'s username was already changed ${MAX_USERNAME_CHANGES} times in the last 30 days. Try again later.`);
    }
    fail("/parent/kid/new", "That username just changed. Reload the page and try again.");
  }

  revalidatePath("/parent/kid/new");
  revalidatePath(`/kid/${childId}`);
  redirect(`/parent/kid/new?uname=changed&name=${encodeURIComponent(kid.display_name)}`);
}

/** P141: a parent sets one of their own kids' avatar from the built-in set. */
export async function setKidAvatarByParent(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const childId = String(formData.get("child_id") ?? "");
  const avatar = String(formData.get("avatar") ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(childId) || !isAvatarKey(avatar)) fail("/parent/kid/new", "Pick one of the avatars.");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();
  const rows = await sql()`
    UPDATE children SET avatar = ${avatar}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    RETURNING display_name
  `;
  const kid = rows[0] as { display_name: string } | undefined;
  if (!kid) fail("/parent/kid/new", "Kid not found");
  revalidatePath("/parent/kid/new");
  redirect(`/parent/kid/new?avatar=set&name=${encodeURIComponent(kid.display_name)}`);
}
