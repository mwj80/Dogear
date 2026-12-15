"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { isUuid } from "@/lib/ids";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isHouseholdFrozen } from "@/lib/fraud";
import { curatedById } from "@/lib/curated-rewards";
import { failedCardChoices } from "@/lib/failed-card-choice";

const REWARD_NOT_FOUND_MESSAGE = "That reward wasn't found.";

/**
 * P180: pick the gift card for an unlocked reward whose card failed with "needs_product".
 * Only a card priced at exactly what was charged (failedCardChoices). Saves the card on the
 * reward and marks the release "product_chosen" (still failed). Does not order anything:
 * the parent presses Retry, which runs the normal checks.
 */
export async function chooseFailedCard(releaseId: string, formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  // P562 (LIT-107 #4): a malformed release id (only possible by editing the form) gets a message on the parent page
  // instead of a Postgres "invalid input syntax for type uuid" error page. Checked before anything is read or changed.
  if (!isUuid(String(releaseId ?? ""))) fail("/parent", REWARD_NOT_FOUND_MESSAGE);
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  if (await isHouseholdFrozen(household.household_id)) return;

  const curated = curatedById(String(formData.get("curated_id") ?? ""));
  if (!curated || !curated.productId) return;

  const db = sql();
  const rows = await db`
    SELECT rr.id::text AS id, rr.reward_id::text AS reward_id, COALESCE(rr.amount_cents, 0)::int AS amount_cents,
           r.reward_type, r.cost_cents, COALESCE(r.shortfall_cents, 0)::int AS shortfall_cents,
           (r.criteria_json->>'tremendous_product_id') IS NOT NULL AS has_product,
           (SELECT COALESCE(SUM(l.amount_cents), 0)::int FROM ledger l WHERE l.reward_id = r.id AND l.kind = 'spend') AS spent_cents,
           (SELECT COALESCE(SUM(l.amount_cents), 0)::int FROM ledger l WHERE l.reward_id = r.id AND l.kind = 'adjust') AS adjusted_cents,
           (SELECT gift_multiplier FROM admin_rates LIMIT 1) AS gift_multiplier
    FROM reward_releases rr
    JOIN rewards r ON r.id = rr.reward_id
    JOIN children c ON c.id = r.child_id
    WHERE rr.id = ${releaseId}::uuid
      AND c.household_id = ${household.household_id}::uuid
      AND rr.status = 'failed'
      AND rr.identifier = 'needs_product'
      AND rr.code IS NULL
      AND rr.ordered_at IS NULL
      AND r.status = 'unlocked'
    LIMIT 1
  `;
  const row = rows[0] as
    | { id: string; reward_id: string; amount_cents: number; reward_type: string; cost_cents: number; shortfall_cents: number; has_product: boolean; spent_cents: number; adjusted_cents: number; gift_multiplier: string | number | null }
    | undefined;
  if (!row) return;
  const choices = failedCardChoices({
    rewardType: row.reward_type,
    hasProduct: !!row.has_product,
    costCents: Number(row.cost_cents),
    spentCents: Number(row.spent_cents),
    adjustedCents: Number(row.adjusted_cents),
    shortfallCents: Number(row.shortfall_cents),
    amountCents: Number(row.amount_cents),
    giftMultiplier: Number(row.gift_multiplier ?? 1)
  });
  if (!choices.some((o) => o.id === curated.id)) return;

  const amountCents = Math.round(curated.amount * 100);
  // Claim the release first so a double submit cannot write twice.
  const claimed = await db`
    UPDATE reward_releases
    SET identifier = 'product_chosen', amount_cents = ${amountCents}
    WHERE id = ${row.id}::uuid AND status = 'failed' AND identifier = 'needs_product' AND code IS NULL AND ordered_at IS NULL
    RETURNING id
  `;
  if (!claimed[0]) return;
  await db`
    UPDATE rewards
    SET criteria_json = COALESCE(criteria_json, '{}'::jsonb)
      || jsonb_build_object('tremendous_product_id', ${curated.productId}::text, 'tremendous_amount', ${curated.amount}::numeric)
    WHERE id = ${row.reward_id}::uuid AND (criteria_json->>'tremendous_product_id') IS NULL
  `;
  revalidatePath("/parent");
}
