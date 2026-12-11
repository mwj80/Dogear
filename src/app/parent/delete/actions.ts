"use server";

import { auth, clerkClient } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { countUsedCards } from "@/lib/recent-used-cards";

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export async function deleteAccount(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const confirm = String(formData.get("confirm") ?? "").trim();
  if (confirm !== "DELETE") {
    redirect("/parent/delete?error=confirm");
  }

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  const pot = Number(household.pot_available_cents ?? 0);
  const openRows = await db`
    SELECT count(*)::int AS n
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${household.household_id}::uuid
      AND (
        rr.status IN ('pending', 'awaiting_funds', 'ordering', 'held')
        OR (rr.status = 'unmatched' AND rr.code IS NOT NULL AND rr.code <> '')
      )
  `;
  const open = Number((openRows[0] as { n?: number } | undefined)?.n ?? 0);
  if (pot > 0 || open > 0) {
    redirect(`/parent/delete?error=balance&pot=${pot}&cards=${open}`);
  }
  // Cards marked "Reward used" count for good: a chargeback must always find this family.
  if ((await countUsedCards(household.household_id)) > 0) {
    redirect("/parent/delete?error=used_cards");
  }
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

  const user = await db`
    SELECT u.id FROM users u WHERE u.clerk_user_id = ${userId} LIMIT 1
  `;
  const row = user[0] as { id: string } | undefined;
  if (row) {
    // Keep money records for fraud and accounting before the cascade removes them:
    // every ledger row (loads, spends, refunds, disputes, Stripe ids) and every
    // gift-card release without its link. Kids, progress and rewards are still removed.
    await db.transaction([
      db`
        INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
        SELECT l.household_id, u.email, u.clerk_user_id, 'ledger', to_jsonb(l)
        FROM ledger l
        JOIN households h ON h.id = l.household_id
        JOIN users u ON u.id = h.parent_user_id
        WHERE u.id = ${row.id}::uuid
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
      `,
      db`
        INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
        SELECT h.id, u.email, u.clerk_user_id, 'household',
               jsonb_build_object('pot_available_cents', h.pot_available_cents, 'pot_loaded_cents', h.pot_loaded_cents,
                                  'created_at', h.created_at, 'frozen_at', h.frozen_at, 'frozen_reason', h.frozen_reason)
        FROM households h
        JOIN users u ON u.id = h.parent_user_id
        WHERE u.id = ${row.id}::uuid
      `,
      // Cascades to household, children, progress, rewards, live ledger, etc.
      db`DELETE FROM users WHERE id = ${row.id}::uuid`
    ]);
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
  redirect("/account-deleted");
}
