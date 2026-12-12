"use server";

import { kidSecret } from "@/lib/kid-secret";
import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { isAdmin, requireAdmin } from "@/lib/admin";
import { ensureSchema } from "@/lib/ensure-schema";
import { claimAttempts } from "@/lib/rate-limit";
import { createHmac, randomInt } from "crypto";
import { isUuid } from "@/lib/ids";
import { fail } from "@/lib/form-error";
import { GIFT_MULTIPLIER_LIMITS } from "@/lib/payout-rules";
import { creditBack } from "@/lib/fraud";
import { auditAdmin } from "@/lib/admin-audit";
import { restoreWonDispute } from "@/lib/dispute-restore";
import { headers } from "next/headers";
import { currentUser } from "@clerk/nextjs/server";
import { processHeldReleases, tryOrderRelease } from "@/lib/check-unlocks";
import { USERNAME_CHANGE_MESSAGES, applyUsernameChange, reasonProblem, releaseUsernameHold } from "@/lib/username";
import { oneLine } from "@/lib/form-text";

export async function updateRates(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  await requireAdmin();

  const raw = String(formData.get("gift_multiplier") ?? "").trim();
  const gift = raw === "" ? NaN : Number(raw);
  // P216: 1.00 to 5.00 (the floor was always 1.00; the cap is new). A bad value goes back to the form with a message
  // and nothing is saved, so the current rate stays.
  const { min, max } = GIFT_MULTIPLIER_LIMITS;
  if (!Number.isFinite(gift)) fail("/admin", "Enter the markup as a number, for example 1.20.");
  if (gift < min) fail("/admin", `The markup must be at least ${min.toFixed(2)}.`);
  if (gift > max) fail("/admin", `The markup can be at most ${max.toFixed(2)}. Nothing was saved.`);

  const db = sql();
  const existing = await db`SELECT id, gift_multiplier FROM admin_rates LIMIT 1`;
  await auditAdmin("update_rates", { details: { gift_multiplier_old: (existing[0] as { gift_multiplier?: unknown } | undefined)?.gift_multiplier ?? null, gift_multiplier_new: gift } });
  if (existing[0]) {
    const id = (existing[0] as { id: string }).id;
    await db`
      UPDATE admin_rates
      SET gift_multiplier = ${gift},
          updated_at = now()
      WHERE id = ${id}::uuid
    `;
  } else {
    await db`
      INSERT INTO admin_rates (gift_multiplier)
      VALUES (${gift})
    `;
  }

  revalidatePath("/admin");
  revalidatePath("/parent");
}

// P91: first-payout review and P90 freeze, admin only.

export async function approveRelease(formData: FormData) {
  await requireAdmin();
  const releaseId = String(formData.get("release_id") ?? "");
  if (!isUuid(releaseId)) return;
  const db = sql();
  await auditAdmin("approve_release", { releaseId });
  const rows = await db`
    UPDATE reward_releases rr
    -- P172: only a first-card approval skips the funds wait ('approved'); a $25-and-up review
    -- approval ('approved_review') still waits for the family's funds to clear.
    SET reviewed_at = now(),
        review_result = CASE WHEN rr.identifier = 'first_review' THEN 'approved' ELSE 'approved_review' END,
        identifier = 'checking'
    FROM rewards r
    WHERE rr.id = ${releaseId}::uuid AND rr.status = 'held' AND rr.identifier IN ('first_review', 'review')
      AND r.id = rr.reward_id
      AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
    RETURNING r.household_id::text AS household_id
  `;
  let householdId = (rows[0] as { household_id?: string } | undefined)?.household_id;
  if (householdId) {
    // Orders now unless the funds hold or the daily cap still apply.
    await tryOrderRelease(releaseId);
    await processHeldReleases(householdId);
  } else {
    // P103: a card queued by the site-wide daily limit. Approve sends it past that
    // limit only; the family's own hold and daily cap still apply.
    const queued = await db`
      UPDATE reward_releases rr
      SET identifier = 'checking'
      FROM rewards r
      WHERE rr.id = ${releaseId}::uuid AND rr.status = 'held' AND rr.identifier = 'site_cap'
        AND r.id = rr.reward_id
        AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
      RETURNING r.household_id::text AS household_id
    `;
    householdId = (queued[0] as { household_id?: string } | undefined)?.household_id;
    if (householdId) await tryOrderRelease(releaseId, { skipSiteCap: true });
  }
  revalidatePath("/admin");
  revalidatePath("/parent");
  // P95: back to the list with a confirmation (the page words it from the database).
  redirect(`/admin?done=${householdId ? "approved" : "noop"}&r=${releaseId}`);
}

// P195: admin "send now" for a card held by the family's 7-day limit (weekly_cap) or the new-family
// daily limit (new_family_cap). Modeled on the site_cap path above: it skips that ONE limit only.
// Frozen families, funds clearing, the family daily limit, review, first-card review, large-load
// review and the site-wide limit are all re-checked, and no refund is made: if another hold
// applies, the card stays held with that reason.
export async function sendReleaseNow(formData: FormData) {
  await requireAdmin();
  const releaseId = String(formData.get("release_id") ?? "");
  if (!isUuid(releaseId)) return;
  const db = sql();
  await auditAdmin("send_release_now", { releaseId });
  let householdId: string | undefined;
  let skip: "weekly" | "new_family" | null = null;
  for (const which of ["weekly", "new_family"] as const) {
    const identifier = which === "weekly" ? "weekly_cap" : "new_family_cap";
    const queued = await db`
      UPDATE reward_releases rr
      SET identifier = 'checking'
      FROM rewards r
      WHERE rr.id = ${releaseId}::uuid AND rr.status = 'held' AND rr.identifier = ${identifier}
        AND r.id = rr.reward_id
        AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
      RETURNING r.household_id::text AS household_id
    `;
    householdId = (queued[0] as { household_id?: string } | undefined)?.household_id;
    if (householdId) { skip = which; break; }
  }
  if (householdId && skip) {
    await tryOrderRelease(releaseId, skip === "weekly" ? { skipWeeklyCap: true } : { skipNewFamilyCap: true });
  }
  revalidatePath("/admin");
  revalidatePath("/parent");
  redirect(`/admin?done=${householdId ? "sent_now" : "noop"}&r=${releaseId}`);
}

// P189: approve a large load that went to review. It then counts like any other load (its normal
// funds hold still applies), and the family's held gift cards are re-checked.
export async function approveLoad(formData: FormData) {
  await requireAdmin();
  const ledgerId = String(formData.get("ledger_id") ?? "");
  if (!isUuid(ledgerId)) return;
  const db = sql();
  await auditAdmin("approve_load", { ledgerId });
  const rows = await db`
    UPDATE ledger SET load_review = 'approved'
    WHERE id = ${ledgerId}::uuid AND kind = 'load' AND load_review = 'pending'
    RETURNING household_id::text AS household_id
  `;
  const householdId = (rows[0] as { household_id?: string } | undefined)?.household_id;
  if (householdId) {
    try {
      await processHeldReleases(householdId);
    } catch (e) {
      console.error("held releases after load approval failed", e instanceof Error ? e.message : e);
    }
  }
  revalidatePath("/admin");
  revalidatePath("/parent");
  redirect(`/admin?done=${householdId ? "load_approved" : "noop"}&r=${ledgerId}`);
}

export async function rejectRelease(formData: FormData) {
  await requireAdmin();
  const releaseId = String(formData.get("release_id") ?? "");
  if (!isUuid(releaseId)) return;
  const db = sql();
  await auditAdmin("reject_release", { releaseId });
  const rows = await db`
    UPDATE reward_releases rr
    SET status = 'canceled', canceled_at = now(), reviewed_at = now(), review_result = 'rejected'
    FROM rewards r
    WHERE rr.id = ${releaseId}::uuid AND rr.status = 'held'
      AND r.id = rr.reward_id
      AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
    RETURNING r.household_id::text AS household_id, r.id::text AS reward_id
  `;
  let row = rows[0] as { household_id?: string; reward_id?: string } | undefined;
  // P358: already rejected (a second click, or the first request stopped after the cancel but before the credit): give the
  // credit again. creditBack credits a reward at most once (its NOT EXISTS check plus the ledger_cancel_credit_once
  // index for two clicks at the same moment), so this only ever fills in a credit that is missing.
  if (!row) {
    const done = await db`
      SELECT r.household_id::text AS household_id, r.id::text AS reward_id
      FROM reward_releases rr
      JOIN rewards r ON r.id = rr.reward_id
      WHERE rr.id = ${releaseId}::uuid AND rr.status = 'canceled' AND rr.review_result = 'rejected'
        AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
      LIMIT 1
    `;
    row = done[0] as { household_id?: string; reward_id?: string } | undefined;
  }
  // Nothing was ordered; what the family spent on the card goes back to its pot.
  if (row?.household_id && row.reward_id) await creditBack(row.household_id, row.reward_id);
  revalidatePath("/admin");
  revalidatePath("/parent");
  redirect(`/admin?done=${row?.household_id ? "rejected" : "noop"}&r=${releaseId}`);
}

export async function unfreezeHousehold(formData: FormData) {
  await requireAdmin();
  const householdId = String(formData.get("household_id") ?? "");
  if (!isUuid(householdId)) return;
  const db = sql();
  // P300: the freeze reason is erased by this click, so it is copied into the audit row first.
  const prior = (await db`SELECT frozen_at::text AS frozen_at, frozen_reason, pot_available_cents::int AS pot FROM households WHERE id = ${householdId}::uuid`)[0] as { frozen_at: string | null; frozen_reason: string | null; pot: number } | undefined;
  await auditAdmin("unfreeze_household", { householdId, details: { was_frozen_at: prior?.frozen_at ?? null, was_frozen_reason: prior?.frozen_reason ?? null, balance_cents: prior?.pot ?? null } });
  await db`
    UPDATE households SET frozen_at = NULL, frozen_reason = NULL
    WHERE id = ${householdId}::uuid
  `;
  await processHeldReleases(householdId);
  revalidatePath("/admin");
  revalidatePath("/parent");
  redirect(`/admin?done=unfrozen&r=${householdId}`);
}

/** P292: an admin gives a family back the money a dispute took, after LitLoot WON it (checked at Stripe now). Never
 *  unfreezes. Same-origin only (Next also checks the Origin of every server action). */
export async function restoreWonDisputeAction(formData: FormData) {
  await requireAdmin();
  const h = await headers();
  const origin = h.get("origin");
  if (origin) {
    let same = false;
    try { same = new URL(origin).host === (h.get("x-forwarded-host") ?? h.get("host")); } catch { same = false; }
    if (!same) notFound();
  }
  const disputeId = String(formData.get("dispute_id") ?? "");
  const { userId } = await auth();
  let email: string | null = null;
  try { email = (await currentUser())?.primaryEmailAddress?.emailAddress ?? null; } catch { email = null; }
  const result = await restoreWonDispute({ disputeId, admin: { clerkUserId: userId ?? null, email } });
  revalidatePath("/admin");
  revalidatePath("/parent");
  redirect(`/admin?dispute=${result}`);
}

// P135: one-time PIN reset code for a kid who forgot their PIN. 10 characters from a 32-character
// alphabet (~50 bits), stored only as a keyed hash, valid 24 hours, single use. The plain code goes back
// to the admin's browser in this one response and is never stored or shown again. Limited to 20 per
// admin per hour and 5 per kid per day; each code is a row in pin_reset_codes (the audit log).
export type PinResetState = { childId: string; code?: string; error?: string } | null;

export async function makePinResetCode(_prev: PinResetState, formData: FormData): Promise<PinResetState> {
  const { userId } = await auth();
  if (!userId || !(await isAdmin())) notFound();
  const childId = String(formData.get("child_id") ?? "");
  if (!isUuid(childId)) return { childId: "", error: "Unknown account." };
  await ensureSchema();
  const db = sql();
  const kids = await db`
    SELECT 1 FROM children WHERE id = ${childId}::uuid AND username IS NOT NULL LIMIT 1
  `;
  if (!kids[0]) return { childId, error: "This account has no username yet, so it cannot use a reset code." };

  const limit = await claimAttempts([
    { key: `pinreset:admin:${userId}`, max: 20, windowSeconds: 3600 },
    { key: `pinreset:kid:${childId}`, max: 5, windowSeconds: 86400 }
  ]);
  if (limit.over) return { childId, error: "Too many reset codes. Try again later." };

  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 10; i++) code += alphabet[randomInt(alphabet.length)];
  const hash = createHmac("sha256", `pinreset:${kidSecret()}`).update(code).digest("hex");
  const made = await db`
    INSERT INTO pin_reset_codes (child_id, code_hash, created_by, expires_at)
    VALUES (${childId}::uuid, ${hash}, ${userId}, now() + interval '24 hours')
    RETURNING id::text AS id
  `;
  const mine = made[0] as { id: string };
  // Only the newest code for a kid stays usable (also when two are made at the same moment).
  await db`
    UPDATE pin_reset_codes SET canceled_at = now()
    WHERE child_id = ${childId}::uuid AND id <> ${mine.id}::uuid
      AND used_at IS NULL AND canceled_at IS NULL
      AND (created_at, id) < (SELECT created_at, id FROM pin_reset_codes WHERE id = ${mine.id}::uuid)
  `;
  return { childId, code: `${code.slice(0, 5)}-${code.slice(5)}` };
}

function adminKidAccessUrl(q: string, extra: string) {
  const query = new URLSearchParams();
  if (q) query.set("q", q);
  const [k, v] = extra.split("=");
  if (k) query.set(k, v ?? "1");
  return `/admin/kid-access?${query.toString()}`;
}

/** P142: an admin changes a kid's username, bypassing the 3-per-30-days limit. Same format, reserved,
 *  rude-word, real-name and uniqueness rules. Requires a reason; logged with the admin's Clerk id. */
export async function changeUsernameAsAdmin(formData: FormData) {
  const { userId } = await auth();
  if (!userId || !(await isAdmin())) notFound();
  const childId = String(formData.get("child_id") ?? "");
  const raw = String(formData.get("username") ?? "");
  const q = oneLine(formData.get("q")).slice(0, 40);
  const reasonRaw = String(formData.get("reason") ?? "");
  if (!isUuid(childId)) redirect(adminKidAccessUrl(q, "error=notfound"));
  const why = reasonProblem(reasonRaw);
  if (why) redirect(adminKidAccessUrl(q, `error=${why}`));
  await ensureSchema();
  const db = sql();
  const rows = await db`
    SELECT display_name, username FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  const kid = rows[0] as { display_name: string; username: string | null } | undefined;
  if (!kid) redirect(adminKidAccessUrl(q, "error=notfound"));
  if (!kid.username) redirect(adminKidAccessUrl(q, "error=none"));

  const result = await applyUsernameChange({
    db,
    childId,
    raw,
    displayName: kid.display_name,
    current: kid.username,
    changedBy: userId,
    owner: "any",
    skipLimit: true,
    reason: reasonRaw.trim().slice(0, 200)
  });
  if (!result.ok) redirect(adminKidAccessUrl(q, `error=${result.error}`));
  revalidatePath("/admin/kid-access");
  revalidatePath(`/kid/${childId}`);
  redirect(adminKidAccessUrl(q, "done=changed"));
}

/** P142: an admin ends a 30-day username hold early so someone else may use the name. Requires a
 *  reason; logged with the admin's Clerk id. */
export async function releaseHoldAsAdmin(formData: FormData) {
  const { userId } = await auth();
  if (!userId || !(await isAdmin())) notFound();
  const holdId = String(formData.get("hold_id") ?? "");
  const q = oneLine(formData.get("q")).slice(0, 40);
  const reasonRaw = String(formData.get("reason") ?? "");
  if (!isUuid(holdId)) redirect(adminKidAccessUrl(q, "error=holdgone"));
  const why = reasonProblem(reasonRaw);
  if (why) redirect(adminKidAccessUrl(q, `error=${why}`));
  await ensureSchema();
  const result = await releaseUsernameHold({
    db: sql(),
    holdId,
    releasedBy: userId,
    reason: reasonRaw
  });
  if (!result.ok) redirect(adminKidAccessUrl(q, "error=holdgone"));
  revalidatePath("/admin/kid-access");
  redirect(adminKidAccessUrl(q, "done=released"));
}
