"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { MAX_KIDS_PER_HOUSEHOLD } from "@/lib/payout-rules";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { giveStarterBooks } from "@/lib/starter-books";
import { hashPin } from "@/lib/kid-auth";
import { PIN_MESSAGES, pinProblem } from "@/lib/pin";
import { householdTimeZone } from "@/lib/family-time-zone";
import { NAME_BLOCKED_MESSAGE, USERNAME_MESSAGES, USERNAME_TRIES_MESSAGE, claimUsernameProbe, displayNameProblem, isUniqueViolation, normalizeUsername, usernameHeld, usernameProblem } from "@/lib/username";
import { clip, oneLine } from "@/lib/form-text";
import { KID_AGE_MESSAGE, parseKidAge } from "@/lib/nine-plus";

export async function createChild(formData: FormData) {
  const { userId } = await auth();
  if (!userId) {
    redirect("/sign-in");
  }

  const name = clip(oneLine(formData.get("display_name")), 40);
  if (!name) fail("/parent/kid/new", "Enter a name.");
  // P348: kids' names are seen by teachers and classmates; the same rude-word check as usernames (new kids only).
  if (displayNameProblem(name)) fail("/parent/kid/new", NAME_BLOCKED_MESSAGE);
  // P322: the age is optional (3 to 17); blank means unknown, which the shop treats as under 13.
  const kidAge = parseKidAge(formData.get("age"));
  if (!kidAge.ok) fail("/parent/kid/new", KID_AGE_MESSAGE);
  const age = kidAge.ok ? kidAge.age : null;
  // P136: every new kid gets a username the parent picks (they sign in with username + PIN).
  const usernameRaw = String(formData.get("username") ?? "");
  const uProblem = usernameProblem(usernameRaw, name);
  if (uProblem) fail("/parent/kid/new", USERNAME_MESSAGES[uProblem]);
  const username = normalizeUsername(usernameRaw);
  // P139: the PIN is set when the kid is added (typed twice), so the new kid can sign in right away.
  const pin = String(formData.get("pin") ?? "").trim();
  const pin2 = String(formData.get("pin2") ?? "").trim();
  if (pin !== pin2) fail("/parent/kid/new", "The two PINs don't match");
  const pinIssue = pinProblem(pin);
  if (pinIssue) fail("/parent/kid/new", PIN_MESSAGES[pinIssue]);

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();

  // P109: a household can have at most MAX_KIDS_PER_HOUSEHOLD kids (kid creation was unlimited).
  const kidCount = await sql()`SELECT count(*)::int AS n FROM children WHERE household_id = ${household.household_id}::uuid`;
  if (Number((kidCount[0] as { n: number } | undefined)?.n ?? 0) >= MAX_KIDS_PER_HOUSEHOLD) {
    fail("/parent/kid/new", `You can add up to ${MAX_KIDS_PER_HOUSEHOLD} kids. Contact support at admin@litloot.net if you need more.`);
  }

  // P146: every try at a name counts against this account's hourly allowance (a try that works counts too).
  const probe = await claimUsernameProbe(`user:${userId}`);
  if (probe.over) fail("/parent/kid/new", USERNAME_TRIES_MESSAGE);
  const taken = await sql()`SELECT 1 FROM children WHERE lower(username) = ${username} LIMIT 1`;
  if (taken[0] || (await usernameHeld(sql(), username))) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
  // P186: a new kid's reading days follow the zone the family already uses.
  const familyZone = await householdTimeZone(household.household_id);
  // P564 (LIT-107 #6): adds to the same family take turns on a per-family lock held for the whole transaction, and the
  // insert itself re-counts the family's kids after that lock, so simultaneous adds stop at exactly
  // MAX_KIDS_PER_HOUSEHOLD. (Before, each add inserted, re-counted and removed its own kid when over, so many adds at
  // once could all back out and wrongly say the family was full.)
  const db = sql();
  let created: Record<string, unknown>[];
  try {
    const [, made] = await db.transaction([
      db`SELECT pg_advisory_xact_lock(hashtext(${`addkid:${household.household_id}`}))`,
      db`
        INSERT INTO children (household_id, display_name, username, pin_hash, timezone, age)
        SELECT ${household.household_id}::uuid, ${name}, ${username}, ${hashPin(pin)}, ${familyZone}, ${age}
        WHERE (SELECT count(*) FROM children WHERE household_id = ${household.household_id}::uuid) < ${MAX_KIDS_PER_HOUSEHOLD}
        RETURNING id::text AS id
      `
    ]);
    created = made as Record<string, unknown>[];
  } catch (e) {
    // Two parents picking the same username at the same moment: the unique index settles it.
    if (isUniqueViolation(e)) fail("/parent/kid/new", USERNAME_MESSAGES.utaken);
    throw e;
  }
  const childId = (created[0] as { id: string } | undefined)?.id;
  // Nothing inserted: the family already had MAX_KIDS_PER_HOUSEHOLD kids when this add got its turn.
  if (!childId) {
    fail("/parent/kid/new", `You can add up to ${MAX_KIDS_PER_HOUSEHOLD} kids. Contact support at admin@litloot.net if you need more.`);
  }
  if (childId) await giveStarterBooks(childId, "parent");

  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
  // P466: confirm the new kid on the Kids page; the page looks the name up from the kid id.
  if (childId) redirect(`/parent/kid/new?kidadded=${childId}`);
}

// P554: these actions' code moved to reward-changes.ts and family-settings.ts (plain server modules). Next only allows
// async functions to be exported from a "use server" file, so each one is still exported here under the same name and
// passes straight through.
import {
  createFinishReward as createFinishRewardImpl,
  removeReward as removeRewardImpl,
  updateReward as updateRewardImpl
} from "./reward-changes";
import {
  rotateFamilyCode as rotateFamilyCodeImpl,
  setOfflineCredit as setOfflineCreditImpl,
  updateParentName as updateParentNameImpl,
  saveFamilyTimeZone as saveFamilyTimeZoneImpl
} from "./family-settings";

export async function createFinishReward(formData: FormData) {
  return createFinishRewardImpl(formData);
}

export async function removeReward(formData: FormData) {
  return removeRewardImpl(formData);
}

export async function updateReward(formData: FormData) {
  return updateRewardImpl(formData);
}

export async function rotateFamilyCode() {
  return rotateFamilyCodeImpl();
}

export async function setOfflineCredit(formData: FormData) {
  return setOfflineCreditImpl(formData);
}

export async function updateParentName(formData: FormData) {
  return updateParentNameImpl(formData);
}

export async function saveFamilyTimeZone(formData: FormData) {
  return saveFamilyTimeZoneImpl(formData);
}
