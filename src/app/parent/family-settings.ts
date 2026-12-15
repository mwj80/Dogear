// P554: the family settings actions (family code, offline credit, parent name, family time zone), moved as-is from
// actions.ts. This file is NOT "use server": the form actions are still the ones in actions.ts, which call these.
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { sql } from "@/lib/db";
import { familyCode as newFamilyCode } from "@/lib/ensure-household";
import { claimAttempts } from "@/lib/rate-limit";
import { ensureSchema } from "@/lib/ensure-schema";
import { TIME_ZONE_CHANGE_DAYS, timeZoneChangeDateLabel } from "@/lib/family-time-zone";
import { DEFAULT_TIME_ZONE, safeTimeZone } from "@/lib/today";
import { isUniqueViolation } from "@/lib/username";
import { clip, oneLine } from "@/lib/form-text";
import { householdOfUser } from "./actions-shared";

/** P258: how many new family codes one family can make per day. */
const FAMILY_CODE_ROTATIONS_PER_DAY = 5;

/**
 * P258: a parent replaces their family code (it was shared too widely). The old code stops working at once:
 * kid sign-in looks the household up by its current code. Kids with a username sign in without the family
 * code and are not affected. Only the signed-in parent's own household is changed (the id comes from their
 * session, never from the form).
 */
export async function rotateFamilyCode() {
  const household = await householdOfUser();
  await ensureSchema();
  const back = "/parent/settings";
  const claim = await claimAttempts([
    { key: `famcode:${household.household_id}`, max: FAMILY_CODE_ROTATIONS_PER_DAY, windowSeconds: 86400 }
  ]);
  if (claim.over) {
    fail(back, `You can make a new family code up to ${FAMILY_CODE_ROTATIONS_PER_DAY} times a day. Try again tomorrow.`);
  }
  const db = sql();
  let made = false;
  for (let attempt = 0; attempt < 5 && !made; attempt++) {
    try {
      const rows = await db`
        UPDATE households
        SET family_code = ${newFamilyCode()}
        WHERE id = ${household.household_id}::uuid
          AND parent_user_id = ${household.user_id}::uuid
        RETURNING id
      `;
      made = !!rows[0];
      if (!made) break;
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
    }
  }
  if (!made) {
    await claim.release();
    fail(back, "Could not make a new family code. Try again.");
  }
  revalidatePath(back);
  // Only a fixed word travels in the URL, never the code.
  redirect(`${back}?famcode=new`);
}

/**
 * P264: turn offline reading credit on or off for the whole family (households.offline_credit_off; on by default).
 * Only fixed words travel in the URL.
 */
export async function setOfflineCredit(formData: FormData) {
  const household = await householdOfUser();
  const back = "/parent/settings";
  const off = String(formData.get("offline_credit") ?? "") === "off";
  try {
    await sql()`
      UPDATE households SET offline_credit_off = ${off}
      WHERE id = ${household.household_id}::uuid
        AND parent_user_id = ${household.user_id}::uuid
    `;
  } catch {
    redirect(`${back}?offline=unavailable#offline-reading`);
  }
  revalidatePath(back);
  revalidatePath("/kid", "layout");
  redirect(`${back}?offline=${off ? "off" : "on"}#offline-reading`);
}

export async function updateParentName(formData: FormData) {
  const { userId } = await auth();
  if (!userId) return;
  const name = clip(oneLine(formData.get("display_name")), 60);
  // P459 (Matt, Dec 14): a blank (or spaces-only) name is not saved, and Settings says "Enter a name."
  if (!name) redirect("/parent/settings?name=blank");

  await ensureSchema();
  const db = sql();
  await db`
    UPDATE users
    SET display_name = ${name}
    WHERE clerk_user_id = ${userId}
  `;
  revalidatePath("/parent");
  revalidatePath("/parent/settings");
  // P452 (Matt, Dec 14): confirm the save on Settings.
  redirect("/parent/settings?name=saved");
}

/**
 * P186: save this device's time zone as the family's. Every kid in the household gets it, so reading
 * days (page_log days, today's pages, streaks) follow it. Earlier reading days stay as recorded, and
 * payout day limits stay on America/New_York.
 * P196: the first save is free; after that the family zone can change once every 30 days
 * (households.time_zone_saved_at). Saving the zone every kid already has is not a change and is not
 * recorded. A refused save changes nothing and says when the next change is allowed.
 */
export async function saveFamilyTimeZone(formData: FormData) {
  const household = await householdOfUser();
  const raw = String(formData.get("time_zone") ?? "").trim();
  const tz = safeTimeZone(raw);
  if (tz !== raw && raw !== DEFAULT_TIME_ZONE) return;
  const db = sql();
  try {
    // The database must know the zone too, or nothing is saved.
    await db`SELECT (now() AT TIME ZONE ${tz})::date AS d`;
  } catch {
    return;
  }
  await ensureSchema();
  // One statement, so the check and the change cannot be split: the household row is claimed only
  // when it is the first save or the last change is 30+ days old, and only if some kid would change.
  const res = await db`
    WITH claim AS (
      UPDATE households SET time_zone_saved_at = now()
      WHERE id = ${household.household_id}::uuid
        AND (time_zone_saved_at IS NULL OR time_zone_saved_at <= now() - make_interval(days => ${TIME_ZONE_CHANGE_DAYS}))
        AND EXISTS (SELECT 1 FROM children WHERE household_id = ${household.household_id}::uuid AND timezone IS DISTINCT FROM ${tz})
      RETURNING id
    ), upd AS (
      UPDATE children SET timezone = ${tz}
      WHERE household_id = ${household.household_id}::uuid AND timezone IS DISTINCT FROM ${tz}
        AND EXISTS (SELECT 1 FROM claim)
      RETURNING id
    )
    SELECT (SELECT count(*) FROM claim)::int AS claimed, (SELECT count(*) FROM upd)::int AS changed
  `;
  if (Number((res[0] as { claimed?: number } | undefined)?.claimed ?? 0) === 0) {
    const why = await db`
      SELECT (SELECT count(*) FROM children WHERE household_id = ${household.household_id}::uuid AND timezone IS DISTINCT FROM ${tz})::int AS would_change,
             (SELECT time_zone_saved_at + make_interval(days => ${TIME_ZONE_CHANGE_DAYS}) FROM households WHERE id = ${household.household_id}::uuid)::text AS next_at
    `;
    const w = why[0] as { would_change?: number; next_at?: string | null } | undefined;
    if (Number(w?.would_change ?? 0) > 0 && w?.next_at) {
      const when = timeZoneChangeDateLabel(w.next_at);
      fail("/parent", `The family time zone was changed recently, so it can't be changed again yet. You can change it again on ${when}.`);
    }
    return; // same zone as every kid already has: nothing to change
  }
  revalidatePath("/parent");
  revalidatePath("/parent/kid", "layout");
  revalidatePath("/kid", "layout");
  // P462 (Matt, Dec 14): confirm the saved family time zone on the parent dashboard.
  redirect("/parent?tz=saved");
}
