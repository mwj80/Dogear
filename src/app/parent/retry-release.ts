"use server";

import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { getTremendousOrderLink } from "@/lib/tremendous";
import { tryOrderRelease } from "@/lib/check-unlocks";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { isUuid } from "@/lib/ids";
import { cancelIfFrozen, isHouseholdFrozen } from "@/lib/fraud";
import { sendCardReadyEmail } from "@/lib/card-ready-email";

const REWARD_NOT_FOUND_MESSAGE = "That reward wasn't found.";

/**
 * Retry a failed gift card. P107: a retry is a fresh order, so it goes through the same
 * review, funds hold (including the new-card hold), household daily cap and site-wide daily
 * cap as a new card (tryOrderRelease). When one applies the card goes back to "held" with the
 * reason instead of being ordered. An order that already exists at Tremendous (found by its
 * external id) is just linked, as before: nothing new is paid out.
 */
export async function retryRelease(releaseId: string) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  // P562 (LIT-107 #4): a malformed release id (only possible by editing the form) gets a message on the parent page
  // instead of a Postgres "invalid input syntax for type uuid" error page. Checked before anything is read or changed.
  if (!isUuid(String(releaseId ?? ""))) fail("/parent", REWARD_NOT_FOUND_MESSAGE);
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  if (await isHouseholdFrozen(household.household_id)) return;

  const db = sql();
  const claimed = await db`
    UPDATE reward_releases rr
    SET status = 'ordering',
        retry_count = COALESCE(rr.retry_count, 0) + 1
    FROM rewards r
    JOIN children c ON c.id = r.child_id
    WHERE rr.id = ${releaseId}::uuid
      AND rr.status = 'failed'
      AND rr.reward_id = r.id
      AND c.household_id = ${household.household_id}::uuid
    RETURNING rr.id, rr.reward_id
  `;
  const row = claimed[0] as { id: string; reward_id: string } | undefined;
  if (!row) return;

  // An order already exists for this card (the first attempt got through): link it.
  const existing = await getTremendousOrderLink(`reward-${row.reward_id}`);
  if (existing) {
    await db`UPDATE reward_releases SET status = 'pending', code = ${existing} WHERE id = ${releaseId}::uuid`;
    // P192: if a freeze landed while this card was 'ordering', cancel it now like the freeze would.
    await cancelIfFrozen(household.household_id);
    // P338: tell the parent the card is ready (once per card).
    await sendCardReadyEmail(releaseId);
    revalidatePath("/parent");
    return;
  }

  // Otherwise it is a new order: park it as held and let the normal checks decide.
  // ordered_at is cleared so a card that is held does not count toward anyone's daily cap.
  await db`
    UPDATE reward_releases
    SET status = 'held', identifier = 'checking', held_until = NULL, ordered_at = NULL
    WHERE id = ${releaseId}::uuid AND status = 'ordering'
  `;
  await tryOrderRelease(releaseId);
  revalidatePath("/parent");
}
