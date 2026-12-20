"use server";

import { auth, clerkClient } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { accountEmail, countUndeliveredCards, emailCardsBeforeDelete, listDeliveredCards } from "@/lib/delete-cards";
import { refundLeftoverForDelete, type LeftoverRefundResult } from "@/lib/delete-refund";
import { removeRobloxPerksBefore, robloxPerksEnabled } from "@/lib/roblox-perks";
import { classIdsOfKids } from "@/lib/assignment-books";
import { pruneClassBooks } from "@/lib/family-books";

export async function deleteAccount(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") {
    redirect("/parent/delete?error=confirm");
  }

  // P570: read the existing family with a plain SELECT instead of ensureHousehold, which creates a users row (and a
  // household) when there is none. A second Delete submit that arrives after the first one deleted the account used to
  // recreate a bare users row here. If the account or its family is already gone, go straight to /account-deleted.
  const db = sql();
  const found = (await db`
    SELECT h.id AS household_id, h.pot_available_cents
    FROM users u
    JOIN households h ON h.parent_user_id = u.id
    WHERE u.clerk_user_id = ${userId}
    LIMIT 1
  `) as { household_id: string; pot_available_cents: number }[];
  if (!found[0]) redirect("/account-deleted");
  const household = found[0];
  const pot = Number(household.pot_available_cents ?? 0);
  // P334: gift cards that were created and not redeemed no longer block (they are emailed below); orders still being
  // created, on hold or waiting for funds do. No Tremendous cancel calls.
  const undelivered = await countUndeliveredCards(household.household_id);
  if (undelivered.processing + undelivered.waiting > 0) {
    redirect(`/parent/delete?error=issuing&p=${undelivered.processing}&w=${undelivered.waiting}`);
  }
  // P341: cards marked "Reward used" ('sent') no longer block deleting (Apple requires in-app deletion). Their release
  // rows, like every gift card and ledger row, are archived into money_records_archive below before anything is
  // removed, so chargeback and fraud lookups on the deleted family (lib/deleted-family.ts) still find them.
  // A frozen household or one that owes money (negative pot after a dispute or
  // refund) cannot delete itself; support has to settle it first.
  const frozenRows = await db`
    SELECT 1 FROM households
    WHERE id = ${household.household_id}::uuid
      AND (frozen_at IS NOT NULL OR pot_available_cents < 0)
    LIMIT 1
  `;
  if (frozenRows[0]) {
    redirect("/parent/delete?error=frozen");
  }

  // P332: refund the leftover balance (read from the database here) to the card before anything is deleted.
  // Delete only if it is fully refunded and settled; otherwise nothing is deleted, refunds that went through stay
  // recorded, and the page tells the parent to email support.
  let refund: LeftoverRefundResult;
  try {
    refund = await refundLeftoverForDelete(household.household_id);
  } catch (err) {
    console.error("delete refund error", err instanceof Error ? err.message : err);
    refund = { ok: false, refundedCents: 0, remainingCents: pot, reason: "failed" };
  }
  if (!refund.ok) {
    redirect(`/parent/delete?error=${refund.reason === "pending" ? "refund_pending" : "refund"}&refunded=${refund.refundedCents}`);
  }
  // Re-check after the refunds (a gift card or a freeze can land while Stripe answered).
  const lateRows = await db`
    SELECT (h.frozen_at IS NOT NULL OR h.pot_available_cents <> 0) AS blocked
    FROM households h
    WHERE h.id = ${household.household_id}::uuid
  `;
  const late = lateRows[0] as { blocked?: boolean } | undefined;
  const lateUndelivered = await countUndeliveredCards(household.household_id);
  if ((late && late.blocked) || lateUndelivered.processing + lateUndelivered.waiting > 0) {
    redirect(`/parent/delete?error=refund&refunded=${refund.refundedCents}`);
  }

  // P334: the delivered, unredeemed gift cards go to the parent's account email (and only there) before anything is
  // deleted. If the email is not accepted, nothing is deleted (the refund above stays recorded, and a retry refunds
  // nothing more: the balance is $0 now). The cards are read once, emailed, and checked again just before deleting.
  const cards = await listDeliveredCards(household.household_id, true);
  if (cards.length > 0) {
    const to = await accountEmail(household.household_id);
    let sent = false;
    if (to) {
      try {
        sent = await emailCardsBeforeDelete(to, cards);
      } catch (err) {
        console.error("delete cards email error", err instanceof Error ? err.name : "error");
      }
    }
    if (!sent) redirect(`/parent/delete?error=cards_email&refunded=${refund.refundedCents}`);
    const again = await listDeliveredCards(household.household_id, false);
    const sentIds = cards.map((c) => c.id).sort().join(",");
    if (again.map((c) => c.id).sort().join(",") !== sentIds) redirect(`/parent/delete?error=cards_changed&refunded=${refund.refundedCents}`);
  }

  // P333: how much this delete refunded to the card, for the line on /account-deleted. Read before the ledger rows are
  // archived and removed: the refunds this delete recorded ("(account delete)"), minus any that later failed and were
  // credited back (such a refund blocks the delete above, so this is only a guard). Display only.
  let refundedForDelete = 0;
  try {
    const sumRows = await db`
      SELECT COALESCE(SUM(CASE
        WHEN l.note LIKE '%(account delete)%' AND l.stripe_ref_id NOT LIKE '%:failed' THEN l.amount_cents
        WHEN l.note LIKE 'Refund failed, credited back:%(account delete)%' THEN l.amount_cents
        ELSE 0 END), 0)::int AS cents
      FROM ledger l
      WHERE l.household_id = ${household.household_id}::uuid AND l.kind = 'adjust'
    `;
    refundedForDelete = Math.max(0, Number((sumRows[0] as { cents?: number } | undefined)?.cents ?? 0));
  } catch (err) {
    console.error("delete refund total read failed", err instanceof Error ? err.message : err);
  }
  // P571: classes this family's kids are in, read before the delete, so their remaining students can be tidied after.
  const classIdsBefore = await classIdsOfKids(
    ((await db`SELECT id::text AS id FROM children WHERE household_id = ${household.household_id}::uuid`) as { id: string }[]).map((r) => r.id)
  );
  const user = await db`
    SELECT u.id FROM users u WHERE u.clerk_user_id = ${userId} LIMIT 1
  `;
  const row = user[0] as { id: string } | undefined;
  if (row) {
    // Roblox perks: the family's game entries go before the delete cascades the links away (no-op when the flag is off).
    await removeRobloxPerksBefore({ householdId: household.household_id });
    // P411: a teen who signed up on their own and was linked to this family keeps their own account (same rule as P409).
    // Their Roblox link was this parent's consent record, so it ends here (table only exists with the flag on).
    if (robloxPerksEnabled()) {
      try {
        await db`
          DELETE FROM kid_roblox_links
          WHERE child_id IN (SELECT id FROM children WHERE household_id = ${household.household_id}::uuid AND linked_at IS NOT NULL)
        `;
      } catch (err) {
        console.error("roblox link cleanup before account delete failed", err instanceof Error ? err.message : err);
      }
    }
    // Keep money records for fraud and accounting before the cascade removes them:
    // every ledger row (loads, spends, refunds, disputes, Stripe ids) and every
    // gift-card release without its link. Kids the parent added, their progress and rewards are still removed.
    await db.transaction([
      // P570: lock this account's users row first. Two or more Delete submits at the same moment used to all read the
      // live rows and each archive them, so money_records_archive got duplicate copies. Now the others wait here; once
      // the first has deleted the row, they find nothing and the guards below skip their archive inserts.
      db`SELECT id FROM users WHERE id = ${row.id}::uuid FOR UPDATE`,
      db`
        INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
        SELECT l.household_id, u.email, u.clerk_user_id, 'ledger', to_jsonb(l)
        FROM ledger l
        JOIN households h ON h.id = l.household_id
        JOIN users u ON u.id = h.parent_user_id
        WHERE u.id = ${row.id}::uuid
          AND EXISTS (SELECT 1 FROM users lu WHERE lu.id = ${row.id}::uuid)
      `,
      db`
        INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
        SELECT h.id, u.email, u.clerk_user_id, 'reward_release',
               to_jsonb(rr) - 'code' || jsonb_build_object('cost_cents', r.cost_cents, 'reward_type', r.reward_type)
        FROM reward_releases rr
        JOIN rewards r ON r.id = rr.reward_id
        JOIN households h ON h.id = r.household_id
        JOIN users u ON u.id = h.parent_user_id
        WHERE u.id = ${row.id}::uuid
          AND EXISTS (SELECT 1 FROM users lu WHERE lu.id = ${row.id}::uuid)
      `,
      db`
        INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
        SELECT h.id, u.email, u.clerk_user_id, 'household',
               jsonb_build_object('pot_available_cents', h.pot_available_cents, 'pot_loaded_cents', h.pot_loaded_cents,
                                  'created_at', h.created_at, 'frozen_at', h.frozen_at, 'frozen_reason', h.frozen_reason,
                                  -- P551 (Matt, Dec 15): a new family with this verified email starts with these free books used.
                                  'free_books_used', to_jsonb(h)->'free_books_used')
        FROM households h
        JOIN users u ON u.id = h.parent_user_id
        WHERE u.id = ${row.id}::uuid
          AND EXISTS (SELECT 1 FROM users lu WHERE lu.id = ${row.id}::uuid)
      `,
      // P411: linked teens are unlinked, not deleted. A gift card record of theirs that is not tied to a reward (rare) is
      // archived like the rest (code left out) and removed, so no card link is left on an account that outlives the family.
      // The cards tied to the family's rewards were archived above and go with those rewards.
      db`
        INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
        SELECT h.id, u.email, u.clerk_user_id, 'reward_release', to_jsonb(rr) - 'code'
        FROM reward_releases rr
        JOIN children c ON c.id = rr.child_id
        JOIN households h ON h.id = c.household_id
        JOIN users u ON u.id = h.parent_user_id
        WHERE u.id = ${row.id}::uuid AND c.linked_at IS NOT NULL AND rr.reward_id IS NULL
          AND EXISTS (SELECT 1 FROM users lu WHERE lu.id = ${row.id}::uuid)
      `,
      db`
        DELETE FROM reward_releases
        WHERE reward_id IS NULL
          AND child_id IN (SELECT id FROM children WHERE household_id = ${household.household_id}::uuid AND linked_at IS NOT NULL)
      `,
      db`
        UPDATE children
        SET household_id = NULL, linked_at = NULL, can_self_purchase = false, show_reward_codes = false
        WHERE household_id = ${household.household_id}::uuid AND linked_at IS NOT NULL
      `,
      // Cascades to household, the kids the parent added, progress, rewards, live ledger, etc. (not the unlinked teens)
      db`DELETE FROM users WHERE id = ${row.id}::uuid`
    ]);
    // P571: a class that lost this family may have dropped below 3 families; its free class copies then leave the other students.
    if (classIdsBefore.length) {
      try {
        const rest = (await db`SELECT DISTINCT child_id::text AS id FROM enrollments WHERE class_id = ANY(${classIdsBefore}::uuid[])`) as { id: string }[];
        await pruneClassBooks(rest.map((r) => r.id));
      } catch (err) {
        console.error("class book cleanup after account delete failed", err instanceof Error ? err.message : err);
      }
    }
  }

  let clerkOk = false;
  try {
    const client = await clerkClient();
    await client.users.deleteUser(userId);
    clerkOk = true;
  } catch (err) {
    console.error("Clerk user delete failed", err);
    try {
      const client = await clerkClient();
      await client.users.deleteUser(userId);
      clerkOk = true;
    } catch (err2) {
      console.error("Clerk user delete retry failed", err2);
    }
  }
  if (!clerkOk) {
    redirect("/parent/delete?error=clerk");
  }
  // P331: /account-deleted ends the deleted account's leftover sign-in and says it is gone (/sign-in bounced it into /parent).
  redirect(refundedForDelete > 0 ? `/account-deleted?refunded=${refundedForDelete}` : "/account-deleted");
}
