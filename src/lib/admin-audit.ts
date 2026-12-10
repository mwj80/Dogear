import { auth, currentUser } from "@clerk/nextjs/server";
import { sql } from "./db";

/**
 * P300: who did what on the admin pages that move money or lift a freeze. One row per click in
 * money_records_archive (source 'admin_action'; no schema change): the admin's sign-in id and email, the action, the
 * time, the family when there is one, and what the click replaced (the freeze reason and balance for an unfreeze, the
 * old and new rate for a rate change). user_email stays empty on purpose so the deleted-family lookups, which read
 * that column, never see these rows.
 * Written BEFORE the change and awaited: if the audit row cannot be written, the change is not made.
 */
export async function auditAdmin(
  action: string,
  o: { householdId?: string | null; releaseId?: string; ledgerId?: string; details?: Record<string, unknown> } = {}
) {
  const { userId } = await auth();
  let email: string | null = null;
  try {
    email = (await currentUser())?.primaryEmailAddress?.emailAddress ?? null;
  } catch {
    email = null;
  }
  const db = sql();
  let householdId = o.householdId ?? null;
  if (!householdId && o.releaseId) {
    const r = await db`SELECT r.household_id::text AS id FROM reward_releases rr JOIN rewards r ON r.id = rr.reward_id WHERE rr.id = ${o.releaseId}::uuid LIMIT 1`;
    householdId = (r[0] as { id?: string } | undefined)?.id ?? null;
  } else if (!householdId && o.ledgerId) {
    const r = await db`SELECT household_id::text AS id FROM ledger WHERE id = ${o.ledgerId}::uuid LIMIT 1`;
    householdId = (r[0] as { id?: string } | undefined)?.id ?? null;
  }
  const record = {
    action,
    admin_clerk_user_id: userId ?? null,
    admin_email: email,
    release_id: o.releaseId ?? null,
    ledger_id: o.ledgerId ?? null,
    ...(o.details ?? {})
  };
  await db`
    INSERT INTO money_records_archive (household_id, user_email, clerk_user_id, source, record)
    VALUES (${householdId}::uuid, NULL, ${userId ?? null}, 'admin_action', ${JSON.stringify({ ...record, at: new Date().toISOString() })}::jsonb)
  `;
}
