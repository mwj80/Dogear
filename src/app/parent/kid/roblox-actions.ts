"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isUuid } from "@/lib/ids";
import { clip, oneLine } from "@/lib/form-text";
import { claimAttempts } from "@/lib/rate-limit";
import {
  ROBLOX_CONSENT_METHOD,
  lookupRobloxUserId,
  lookupRobloxUsername,
  pushRobloxPerks,
  removeRobloxPerks,
  robloxPerksEnabled,
  robloxUserId,
  robloxUsernameProblem
} from "@/lib/roblox-perks";

/** Roblox perks (v1): parent-only linking of a kid's Roblox account. Every action refuses when the flag is off. */
const PAGE = "/parent/kid/new";
const ROBLOX_OFF_MESSAGE = "Roblox perks are not available yet.";
const ROBLOX_CONSENT_MESSAGE = "Tick the box to give your consent before linking.";
const ROBLOX_TAKEN_MESSAGE = "That Roblox account is already linked to a LitLoot kid. Unlink it there first.";
const ROBLOX_NOT_FOUND_MESSAGE = "We couldn't find that Roblox username. Check the spelling and try again.";
const ROBLOX_BUSY_MESSAGE = "Couldn't reach Roblox just now. Please try again in a minute.";
const ROBLOX_LIMIT_MESSAGE = "Too many lookups. Please wait a few minutes and try again.";

async function parentAndKid(formData: FormData) {
  if (!robloxPerksEnabled()) fail(PAGE, ROBLOX_OFF_MESSAGE);
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const childId = String(formData.get("child_id") ?? "");
  if (!isUuid(childId)) fail(PAGE, "Kid not found");
  const db = sql();
  const kids = (await db`
    SELECT c.id::text AS id, h.parent_user_id::text AS parent_user_id
    FROM children c JOIN households h ON h.id = c.household_id
    WHERE c.id = ${childId}::uuid AND c.household_id = ${household.household_id}::uuid
    LIMIT 1
  `) as { id: string; parent_user_id: string }[];
  if (!kids[0]) fail(PAGE, "Kid not found");
  return { db, householdId: String(household.household_id), childId, parentUserId: kids[0].parent_user_id };
}

/** Step 1: the parent types the Roblox username; LitLoot looks it up and shows it back for the parent to confirm. */
export async function findRobloxAccount(formData: FormData) {
  const { householdId, childId } = await parentAndKid(formData);
  const username = clip(oneLine(formData.get("roblox_username")), 20).trim();
  const problem = robloxUsernameProblem(username);
  if (problem) fail(PAGE, problem);
  let over = false;
  try {
    over = (await claimAttempts([{ key: `roblox-lookup:${householdId}`, max: 20, windowSeconds: 600 }])).over;
  } catch {
    // limiter unavailable: a lookup is harmless, go on
  }
  if (over) fail(PAGE, ROBLOX_LIMIT_MESSAGE);
  const found = await lookupRobloxUsername(username);
  if (!found.ok) fail(PAGE, found.reason === "limited" ? ROBLOX_LIMIT_MESSAGE : ROBLOX_BUSY_MESSAGE);
  if (!found.user) fail(PAGE, ROBLOX_NOT_FOUND_MESSAGE);
  // Only ids in the URL (P201): the page looks the name up again from Roblox by id.
  redirect(`${PAGE}?rbx_kid=${childId}&rbx_id=${found.user.id}`);
}

/** Step 2: the parent confirms the account and ticks the consent box. Saves the link, then writes the game entry. */
export async function linkRobloxAccount(formData: FormData) {
  const { db, childId, parentUserId } = await parentAndKid(formData);
  const robloxId = robloxUserId(formData.get("roblox_user_id"));
  if (!robloxId) fail(PAGE, ROBLOX_NOT_FOUND_MESSAGE);
  if (String(formData.get("consent") ?? "") !== "yes") fail(PAGE, ROBLOX_CONSENT_MESSAGE);
  const found = await lookupRobloxUserId(robloxId);
  if (!found.ok) fail(PAGE, found.reason === "limited" ? ROBLOX_LIMIT_MESSAGE : ROBLOX_BUSY_MESSAGE);
  if (!found.user) fail(PAGE, ROBLOX_NOT_FOUND_MESSAGE);

  const before = (await db`
    SELECT roblox_user_id::text AS id FROM kid_roblox_links WHERE child_id = ${childId}::uuid LIMIT 1
  `) as { id: string }[];
  const taken = (await db`
    SELECT 1 FROM kid_roblox_links WHERE roblox_user_id = ${robloxId}::bigint AND child_id <> ${childId}::uuid LIMIT 1
  `) as unknown[];
  if (taken[0]) fail(PAGE, ROBLOX_TAKEN_MESSAGE);
  let saved: unknown[] = [];
  try {
    saved = (await db`
      INSERT INTO kid_roblox_links (child_id, roblox_user_id, roblox_username, consent_parent_user_id, consented_at, consent_method)
      VALUES (${childId}::uuid, ${robloxId}::bigint, ${found.user.name}, ${parentUserId}::uuid, now(), ${ROBLOX_CONSENT_METHOD})
      ON CONFLICT (child_id) DO UPDATE
        SET roblox_user_id = EXCLUDED.roblox_user_id, roblox_username = EXCLUDED.roblox_username,
            consent_parent_user_id = EXCLUDED.consent_parent_user_id, consented_at = EXCLUDED.consented_at,
            consent_method = EXCLUDED.consent_method, last_push_status = NULL, last_push_at = NULL
      RETURNING id
    `) as unknown[];
  } catch (e) {
    // Two families linking the same Roblox account at the same moment: the unique index settles it.
    if ((e as { code?: string } | null)?.code === "23505") fail(PAGE, ROBLOX_TAKEN_MESSAGE);
    throw e;
  }
  if (!saved[0]) fail(PAGE, "Kid not found");

  // The kid moved to another Roblox account: the old account's game entry goes.
  const old = before[0]?.id;
  if (old && old !== robloxId) await removeRobloxPerks(old);
  const status = await pushRobloxPerks(robloxId);
  try {
    await db`
      UPDATE kid_roblox_links SET last_push_status = ${status}, last_push_at = now()
      WHERE child_id = ${childId}::uuid AND roblox_user_id = ${robloxId}::bigint
    `;
  } catch (err) {
    console.error("roblox push status save failed", err instanceof Error ? err.message : err);
  }
  revalidatePath(PAGE);
  redirect(`${PAGE}?rbx=linked&kid=${childId}`);
}

/** Unlink: the row goes, and the game entry is removed (a failure there is logged, the unlink still happens). */
export async function unlinkRobloxAccount(formData: FormData) {
  const { db, childId } = await parentAndKid(formData);
  const gone = (await db`
    DELETE FROM kid_roblox_links WHERE child_id = ${childId}::uuid RETURNING roblox_user_id::text AS id
  `) as { id: string }[];
  for (const r of gone) await removeRobloxPerks(r.id);
  revalidatePath(PAGE);
  redirect(`${PAGE}?rbx=unlinked&kid=${childId}`);
}
