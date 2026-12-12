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
import { isUuid } from "@/lib/ids";
import { PIN_MESSAGES, pinProblem } from "@/lib/pin";
import { isAvatarKey } from "@/lib/avatars";
import { USERNAME_CHANGE_MESSAGES, USERNAME_MESSAGES, USERNAME_TRIES_MESSAGE, applyUsernameChange, claimUsernameProbe, isUniqueViolation, normalizeUsername, usernameHeld, usernameProblem } from "@/lib/username";

export async function setKidPin(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const childId = String(formData.get("child_id") ?? "");
  const pin = String(formData.get("pin") ?? "").trim();
  if (!childId || !isUuid(childId)) fail("/parent/kid/new", "Kid not found");
  const pinIssue = pinProblem(pin);
  if (pinIssue) fail("/parent/kid/new", PIN_MESSAGES[pinIssue]);

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const rows = await db`
    SELECT display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  // P351: a kid id that is not in this family (removed in another tab, mistyped, or someone else's) is a message on the
  // form, like the other kid actions, not an error page.
  if (!rows[0]) fail("/parent/kid/new", "Kid not found");

  // P256 (Matt): a new PIN from the parent also lifts this kid's PIN lock (the 1-hour lock and the 24-hour
  // escalated lock of P254) and resets the wrong-try counter. This kid's lockouts counted today (the P254
  // `pinlock:<kid>` rows since midnight New York time) are cleared too, so the fresh PIN starts the day's count at
  // zero: 3 new lockouts are needed before another 24-hour lock. Everything is scoped to the parent's own
  // household, like the PIN update; the count is cleared only if that scoped update changed this kid.
  await db.transaction([
    db`
      UPDATE children
      SET pin_hash = ${hashPin(pin)}, failed_signins = 0, locked_until = NULL
      WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    `,
    db`
      DELETE FROM kid_sign_in_attempts
      WHERE key = ${`pinlock:${childId}`}
        AND EXISTS (
          SELECT 1 FROM children
          WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
        )
      RETURNING id
    `
  ]);

  revalidatePath("/parent/kid/new");
  redirect(`/parent/kid/new?pin=set&kid=${childId}`);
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
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid not found");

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
  // P146: every try at a name counts against this account's hourly allowance (a try that works counts too).
  const probe = await claimUsernameProbe(`user:${userId}`);
  if (probe.over) fail("/parent/kid/new", USERNAME_TRIES_MESSAGE);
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
  redirect(`/parent/kid/new?uname=set&kid=${childId}`);
}

/** P140: a parent changes a kid's username (same rules as picking one). Delegates to applyUsernameChange
 *  (household-owned, 3-per-30-days limit, 30-day hold, audit log). */
export async function changeKidUsername(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const childId = String(formData.get("child_id") ?? "");
  const raw = String(formData.get("username") ?? "");
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid not found");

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

  const result = await applyUsernameChange({
    db,
    childId,
    raw,
    displayName: kid.display_name,
    current: kid.username,
    changedBy: userId,
    owner: "household",
    householdId: household.household_id,
    probeBy: `user:${userId}`
  });
  if (!result.ok) {
    if (result.error === "none") fail("/parent/kid/new", `${kid.display_name} has no username yet. Pick one first.`);
    if (result.error === "same") fail("/parent/kid/new", `That is already ${kid.display_name}'s username.`);
    if (result.error === "limit") fail("/parent/kid/new", `${kid.display_name}'s username was already changed 3 times in the last 30 days. Try again later.`);
    fail("/parent/kid/new", USERNAME_CHANGE_MESSAGES[result.error]);
  }

  revalidatePath("/parent/kid/new");
  revalidatePath(`/kid/${childId}`);
  redirect(`/parent/kid/new?uname=changed&kid=${childId}`);
}

/** P141: a parent sets one of their own kids' avatar from the built-in set. */
export async function setKidAvatarByParent(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const childId = String(formData.get("child_id") ?? "");
  const avatar = String(formData.get("avatar") ?? "");
  if (!isUuid(childId) || !isAvatarKey(avatar)) fail("/parent/kid/new", "Pick one of the avatars.");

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
  redirect(`/parent/kid/new?avatar=set&kid=${childId}`);
}
