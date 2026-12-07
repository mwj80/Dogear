"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isAdmin, requireAdmin } from "@/lib/admin";
import { isUuid } from "@/lib/ids";
import { creditBack } from "@/lib/fraud";
import { processHeldReleases, tryOrderRelease } from "@/lib/check-unlocks";

export async function updateRates(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  await requireAdmin();

  const gift = Number(formData.get("gift_multiplier"));
  if (!Number.isFinite(gift) || gift < 1) {
    throw new Error("Markup must be at least 1.00");
  }

  const db = sql();
  const existing = await db`SELECT id FROM admin_rates LIMIT 1`;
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
  const rows = await db`
    UPDATE reward_releases rr
    SET reviewed_at = now(), review_result = 'approved', identifier = 'checking'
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

export async function rejectRelease(formData: FormData) {
  await requireAdmin();
  const releaseId = String(formData.get("release_id") ?? "");
  if (!isUuid(releaseId)) return;
  const db = sql();
  const rows = await db`
    UPDATE reward_releases rr
    SET status = 'canceled', canceled_at = now(), reviewed_at = now(), review_result = 'rejected'
    FROM rewards r
    WHERE rr.id = ${releaseId}::uuid AND rr.status = 'held'
      AND r.id = rr.reward_id
      AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
    RETURNING r.household_id::text AS household_id, r.id::text AS reward_id
  `;
  const row = rows[0] as { household_id?: string; reward_id?: string } | undefined;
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
  await db`
    UPDATE households SET frozen_at = NULL, frozen_reason = NULL
    WHERE id = ${householdId}::uuid
  `;
  await processHeldReleases(householdId);
  revalidatePath("/admin");
  revalidatePath("/parent");
  redirect(`/admin?done=unfrozen&r=${householdId}`);
}

/** P131: log a reveal and then show that one unclaimed teen's claim code on the admin recovery page. */
export async function revealClaimCode(formData: FormData) {
  const { userId } = await auth();
  if (!userId || !(await isAdmin())) notFound();
  await ensureSchema();

  const childId = String(formData.get("child_id") ?? "");
  const q = String(formData.get("q") ?? "").trim().slice(0, 40);
  if (!isUuid(childId)) notFound();

  const db = sql();
  const kids = await db`
    SELECT 1
    FROM children
    WHERE id = ${childId}::uuid
      AND household_id IS NULL
      AND claim_code IS NOT NULL
    LIMIT 1
  `;
  if (!kids[0]) {
    redirect(`/admin/claim-codes?q=${encodeURIComponent(q)}&error=gone`);
  }
  await db`
    INSERT INTO claim_code_reveals (admin_clerk_user_id, child_id)
    VALUES (${userId}, ${childId}::uuid)
  `;
  redirect(`/admin/claim-codes?q=${encodeURIComponent(q)}&shown=${childId}`);
}
