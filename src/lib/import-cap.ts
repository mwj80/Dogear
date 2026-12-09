import { sql } from "./db";

/**
 * P226: new books one account can bring in from Project Gutenberg per America/New_York day. Each new book is a row
 * in the shared catalog (and, once opened, up to 25 MB of stored epub), so a script on one account could fill the
 * database. Only a book LitLoot did not have yet counts: adding a book that is already in LitLoot (or a curated copy
 * of the same work) to a shelf or an assignment is free.
 *
 * Counted on the existing kid_sign_in_attempts table (key + created_at). A request takes its slot in one statement
 * that counts today's slots and inserts only if fewer than the limit are used, after a per-account lock, so no number
 * of simultaneous requests can go past the limit; a request that turns out not to add a new book gives its slot back.
 * The day is the New York calendar day, the same day the payout limits use.
 */
export const MAX_NEW_IMPORTS_PER_DAY = 50;

export const IMPORT_CAP_MESSAGE = `You can add up to ${MAX_NEW_IMPORTS_PER_DAY} new books from Project Gutenberg per day. Books LitLoot already has don't count. Try again tomorrow (the day starts at midnight, New York time).`;

/** The shop's account is the family (a parent and the kids share one allowance). */
export const householdImportKey = (householdId: string) => `import:h:${householdId}`;
/** A teacher's account. */
export const userImportKey = (userId: string) => `import:u:${userId}`;

/** New books imported today (New York day) under this key. */
export async function importsToday(key: string): Promise<number> {
  const rows = await sql()`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${key}
      AND created_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
  `;
  return Number((rows[0] as { n: number } | undefined)?.n ?? 0);
}

/** Take one of today's slots. `over` is true (and nothing is kept) when the limit is already used. The count and the
 *  insert are one statement run after a lock on this key (one at a time per account), so simultaneous requests
 *  cannot go past the limit. Call `release()` if no new book was actually added after all. */
export async function claimImportSlot(key: string): Promise<{ over: boolean; release: () => Promise<void> }> {
  const db = sql();
  const [, made] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
    db`
      INSERT INTO kid_sign_in_attempts (key)
      SELECT ${key}
      WHERE (
        SELECT count(*) FROM kid_sign_in_attempts
        WHERE key = ${key}
          AND created_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
      ) < ${MAX_NEW_IMPORTS_PER_DAY}
      RETURNING id::text AS id
    `
  ]);
  const id = (made as { id?: string }[])[0]?.id;
  if (!id) return { over: true, release: async () => {} };
  return {
    over: false,
    release: async () => {
      await db`DELETE FROM kid_sign_in_attempts WHERE id = ${id}::uuid`;
    }
  };
}
