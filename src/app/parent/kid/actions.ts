"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { markRewardUsed, restoreReward, REWARD_USED_FROZEN_MESSAGE } from "@/lib/reward-used";
import { isUuid } from "@/lib/ids";
import { MAX_DAILY_GOAL_PAGES, MIN_DAILY_GOAL_PAGES } from "@/lib/goal-pages";
import { clip, oneLine } from "@/lib/form-text";
import { NAME_BLOCKED_MESSAGE, displayNameProblem } from "@/lib/username";
import { KID_AGE_MESSAGE, kidIsUnder13, parseKidAge } from "@/lib/nine-plus";
import { removeRobloxPerksBefore, robloxPerksEnabled } from "@/lib/roblox-perks";
import { classIdsOfKids, endClassBooksForClasses } from "@/lib/assignment-books";

const KID_HAS_GIFT_CARDS_MESSAGE =
  "This kid can't be removed because they have gift card history. Contact support if you need help.";
const TEEN_HAS_GIFT_CARDS_MESSAGE =
  "This teen can't be unlinked because they have gift card history. Contact support if you need help.";

async function householdOfUser() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  return ensureHousehold({ clerkUserId: userId, email, verified });
}

export async function renameKid(formData: FormData) {
  const household = await householdOfUser();
  const childId = String(formData.get("child_id") ?? "");
  const name = clip(oneLine(formData.get("display_name")), 40);
  // P468 (Matt, Dec 14): a blank name says "Enter a name."; a missing kid id keeps "Name is required".
  if (!name) fail("/parent/kid/new", "Enter a name.");
  if (!childId) fail("/parent/kid/new", "Name is required");
  // P213: an id that is not a uuid is "not found" (it used to reach the database and end in an error page).
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid not found");
  // P348: a rename gets the same rude-word check as a new name. Kids already named are never re-checked.
  if (displayNameProblem(name)) fail("/parent/kid/new", NAME_BLOCKED_MESSAGE);
  const db = sql();
  const renamed = (await db`
    UPDATE children
    SET display_name = ${name}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    RETURNING id
  `) as { id: string }[];
  revalidatePath("/parent");
  revalidatePath("/teacher");
  revalidatePath(`/parent/kid/${childId}`);
  revalidatePath(`/kid/${childId}`);
  // P453 (Matt, Dec 14): confirm the rename next to this kid's Name form; the page looks the new name up from the kid id.
  if (renamed[0]) redirect(`/parent/kid/new?renamed=${childId}#name-${childId}`);
}

/** P322: set (or clear) the age of a kid in this family. 3 to 17, or blank = unknown (the shop treats that as under 13).
 *  P326: an age below 13 (or a cleared age) also turns the kid's full-catalog switch off, so it cannot come back on by itself at 13. */
export async function setKidAge(formData: FormData) {
  const household = await householdOfUser();
  const childId = String(formData.get("child_id") ?? "");
  if (!childId || !isUuid(childId)) fail("/parent/kid/new", "Kid not found");
  const parsed = parseKidAge(formData.get("age"));
  if (!parsed.ok) fail("/parent/kid/new", KID_AGE_MESSAGE);
  const age = parsed.ok ? parsed.age : null;
  const db = sql();
  const updated = await db`
    UPDATE children
    SET age = ${age},
        can_browse_adult = CASE WHEN ${kidIsUnder13(age)}::boolean THEN false ELSE can_browse_adult END
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    RETURNING id
  `;
  if (!updated[0]) fail("/parent/kid/new", "Kid not found");
  revalidatePath("/parent/kid/new");
  revalidatePath(`/kid/${childId}/shop`);
  redirect("/parent/kid/new?age=saved&kid=" + encodeURIComponent(childId));
}

export async function setDailyGoal(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const childId = String(formData.get("child_id") ?? "");
  const pages = Number(formData.get("pages") ?? 0);
  // P159: a missing, malformed or other-family kid id shows "Kid not found" (like the avatar form).
  if (!childId || !isUuid(childId)) fail("/parent/kid/new", "Kid not found");
  // P152: a daily goal is a whole number of pages from 1 to 200 (the form also has this max).
  if (!Number.isInteger(pages) || pages < MIN_DAILY_GOAL_PAGES || pages > MAX_DAILY_GOAL_PAGES) {
    fail("/parent/kid/new", `Enter a whole page count from ${MIN_DAILY_GOAL_PAGES} to ${MAX_DAILY_GOAL_PAGES}.`);
  }

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();

  const updated = await db`
    UPDATE children
    SET daily_goal_pages = ${pages}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    RETURNING id
  `;
  if (!updated[0]) fail("/parent/kid/new", "Kid not found");

  revalidatePath("/parent");
  revalidatePath(`/parent/kid/${childId}`);
  // P452 (Matt, Dec 14): confirm the saved daily goal next to this kid's goal form.
  redirect(`/parent/kid/new?goal=saved&kid=${childId}#goal-${childId}`);
}

/**
 * P409: unlink a linked teen from the family and keep the teen's own account (login, PIN, username, books, reading
 * progress, class enrollments). The family keeps all of its money untouched: the balance and the ledger are never
 * changed. What goes: the rewards this family set for the teen (they belong to the family; a paid reward takes money
 * only when it unlocks, and an unlocked paid reward always has a gift card record, which blocks this before we get
 * here), the parent's permission to buy books with family money, and the Roblox link a parent made (flag-gated). Same
 * one transaction as the delete path (P349): the row is locked, the ledger rows are detached from the rewards, and the
 * unlink happens ONLY IF there is still no gift card history, each step looking again. A second click changes nothing.
 */
async function unlinkTeen(db: ReturnType<typeof sql>, householdId: string, childId: string, classIdsBefore: string[] = []): Promise<never> {
  const [, , , done] = await db.transaction([
    db`
      SELECT id FROM children
      WHERE id = ${childId}::uuid AND household_id = ${householdId}::uuid
      FOR UPDATE
    `,
    db`
      UPDATE ledger
      SET reward_id = NULL
      WHERE household_id = ${householdId}::uuid
        AND reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
        AND NOT EXISTS (
          SELECT 1 FROM reward_releases
          WHERE child_id = ${childId}::uuid
             OR reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
        )
    `,
    db`
      DELETE FROM rewards
      WHERE child_id = ${childId}::uuid AND household_id = ${householdId}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM reward_releases
          WHERE child_id = ${childId}::uuid
             OR reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
        )
    `,
    db`
      UPDATE children
      SET household_id = NULL, linked_at = NULL, can_self_purchase = false, show_reward_codes = false
      WHERE id = ${childId}::uuid AND household_id = ${householdId}::uuid AND linked_at IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM reward_releases
          WHERE child_id = ${childId}::uuid
             OR reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
        )
      RETURNING id
    `
  ]);
  if (!done[0]) {
    const still = await db`
      SELECT 1 FROM children WHERE id = ${childId}::uuid AND household_id = ${householdId}::uuid LIMIT 1
    `;
    fail("/parent/kid/new", still[0] ? TEEN_HAS_GIFT_CARDS_MESSAGE : "That teen was already unlinked or is not in your family.");
  }
  // The Roblox link is the parent's consent record for this family; it ends with the link (table only exists with the flag on).
  if (robloxPerksEnabled()) {
    try {
      await db`DELETE FROM kid_roblox_links WHERE child_id = ${childId}::uuid`;
    } catch (err) {
      console.error("roblox link cleanup after unlink failed", err instanceof Error ? err.message : err);
    }
  }
  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
  // P571: the unlinked teen no longer counts as a family in its classes.
  await endClassBooksForClasses(classIdsBefore, [childId]);
  revalidatePath("/parent/classes");
  revalidatePath(`/kid/${childId}`);
  revalidatePath("/kid", "layout");
  redirect("/parent/kid/new?gone=unlinked");
}

export async function removeKid(formData: FormData) {
  const household = await householdOfUser();
  const childId = String(formData.get("child_id") ?? "");
  if (!childId) fail("/parent/kid/new", "Kid not found");
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid not found");
  const db = sql();

  const kids = await db`
    SELECT id, (linked_at IS NOT NULL) AS linked FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  // P409: a teen who signed up on their own and was linked to this family (linked_at set) is unlinked, not deleted: the
  // account, login, books and reading progress stay with the teen. A kid the parent added is removed as before.
  const isLinkedTeen = Boolean((kids[0] as { linked?: boolean } | undefined)?.linked);
  // P337: a kid already removed (another tab, a double tap) is a message on the form, not an error page.
  if (!kids[0]) fail("/parent/kid/new", "That kid was already removed or is not in your family.");

  // Gift card history (any status) feeds the daily cap, the funds hold and the
  // first-payout review. Deleting the kid would cascade it away, so keep the kid.
  const history = await db`
    SELECT 1 FROM reward_releases
    WHERE child_id = ${childId}::uuid
       OR reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
    LIMIT 1
  `;
  if (history[0]) fail("/parent/kid/new", isLinkedTeen ? TEEN_HAS_GIFT_CARDS_MESSAGE : KID_HAS_GIFT_CARDS_MESSAGE);
  // Roblox perks: the game entry goes before the delete cascades the link away (no-op when the flag is off).
  await removeRobloxPerksBefore({ childId });
  // P571: classes this kid is in, read before the removal, so their remaining students can be tidied after.
  const classIdsBefore = await classIdsOfKids([childId]);
  if (isLinkedTeen) return unlinkTeen(db, household.household_id, childId, classIdsBefore);

  // P349: the checks above and the delete used to be separate steps. Two clicks at once both passed them, and a gift
  // card released in between would have been deleted with the kid. Now one transaction locks the kid's row first
  // (a release for this kid cannot be saved while it is held), then unlinks the ledger rows and deletes ONLY IF there
  // is still no gift card history, each step looking again. A second click finds nothing to delete and changes nothing.
  const [, , gone] = await db.transaction([
    db`
      SELECT id FROM children
      WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
      FOR UPDATE
    `,
    db`
      UPDATE ledger
      SET reward_id = NULL
      WHERE household_id = ${household.household_id}::uuid
        AND reward_id IN (
          SELECT id FROM rewards WHERE child_id = ${childId}::uuid
        )
        AND NOT EXISTS (
          SELECT 1 FROM reward_releases
          WHERE child_id = ${childId}::uuid
             OR reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
        )
    `,
    db`
      DELETE FROM children
      WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM reward_releases
          WHERE child_id = ${childId}::uuid
             OR reward_id IN (SELECT id FROM rewards WHERE child_id = ${childId}::uuid)
        )
      RETURNING id
    `
  ]);
  if (!gone[0]) {
    // Nothing was deleted: a gift card appeared after the check above, or another click removed the kid first.
    const still = await db`
      SELECT 1 FROM children WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid LIMIT 1
    `;
    fail("/parent/kid/new", still[0] ? KID_HAS_GIFT_CARDS_MESSAGE : "That kid was already removed or is not in your family.");
  }
  // P571: a class that lost this family may have dropped below 3 families; its free class copies then leave the other students.
  await endClassBooksForClasses(classIdsBefore);

  revalidatePath("/parent");
  revalidatePath("/kid");
  revalidatePath("/parent/kid/new");
  // P434: confirm it, like "Teen unlinked." (only a fixed word travels in the URL).
  redirect("/parent/kid/new?gone=removed");
}

export async function markReleaseSent(formData: FormData) {
  const household = await householdOfUser();
  const db = sql();
  let rewardId = String(formData.get("reward_id") ?? "");
  const releaseId = String(formData.get("release_id") ?? "");
  if ((rewardId && !isUuid(rewardId)) || (releaseId && !isUuid(releaseId))) fail("/parent", "Reward not found");
  if (!rewardId && releaseId) {
    const rows = await db`
      SELECT rr.reward_id::text AS reward_id
      FROM reward_releases rr
      JOIN children c ON c.id = rr.child_id
      WHERE rr.id = ${releaseId}::uuid
        AND c.household_id = ${household.household_id}::uuid
      LIMIT 1
    `;
    rewardId = String((rows[0] as { reward_id?: string } | undefined)?.reward_id ?? "");
  }
  if (!rewardId) fail("/parent", "Reward not found");
  const kids = await db`
    SELECT child_id::text AS child_id FROM rewards
    WHERE id = ${rewardId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const childId = String((kids[0] as { child_id?: string } | undefined)?.child_id ?? "");
  const used = await markRewardUsed(rewardId, { householdId: household.household_id });
  if (used === "frozen") {
    // P191: nothing was written.
    fail("/parent", REWARD_USED_FROZEN_MESSAGE);
  }
  revalidatePath("/parent");
  revalidatePath("/parent", "page");
  if (childId) {
    revalidatePath(`/parent/kid/${childId}`);
    revalidatePath(`/kid/${childId}`);
  }
  redirect(`/parent?updated=${Date.now()}`);
}

export async function restoreRewardUsed(formData: FormData) {
  const household = await householdOfUser();
  const rewardId = String(formData.get("reward_id") ?? "");
  if (!rewardId) fail("/parent", "Reward not found");
  if (!isUuid(rewardId)) fail("/parent", "Reward not found");
  const db = sql();
  const kids = await db`
    SELECT child_id::text AS child_id FROM rewards
    WHERE id = ${rewardId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const childId = String((kids[0] as { child_id?: string } | undefined)?.child_id ?? "");
  await restoreReward(rewardId, { householdId: household.household_id });
  revalidatePath("/parent");
  revalidatePath("/parent", "page");
  if (childId) {
    revalidatePath(`/parent/kid/${childId}`);
    revalidatePath(`/kid/${childId}`);
  }
  redirect(`/parent?updated=${Date.now()}`);
}

export async function toggleShowRewardCodes(formData: FormData) {
  const household = await householdOfUser();
  const childId = String(formData.get("child_id") ?? "");
  const on = formData.get("show_reward_codes") === "on";
  if (!childId) fail("/parent/kid/new", "Kid not found");
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid not found");
  const db = sql();
  const kids = await db`
    SELECT display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  if (!kids[0]) fail("/parent/kid/new", "Kid not found");
  await db`
    UPDATE children
    SET show_reward_codes = ${on}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
  `;
  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
  revalidatePath("/parent/reward/new");
  revalidatePath(`/kid/${childId}`);
  revalidatePath("/kid", "layout");
  redirect(`/parent/kid/new?codes=${on ? "on" : "off"}&kid=${childId}`);
}
