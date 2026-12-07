import { headers } from "next/headers";
import { sql } from "@/lib/db";

/**
 * P109: small shared helpers on the existing kid_sign_in_attempts table (key + created_at),
 * the same pattern kid sign-in and claim codes already use. No new table.
 */

export async function clientIp() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "unknown";
  return forwarded.split(",")[0].trim() || "unknown";
}

export type Limit = { key: string; max: number; windowSeconds: number };

/** True when any key has max or more recorded attempts inside its window. */
export async function overLimit(limits: Limit[]) {
  const db = sql();
  for (const l of limits) {
    const rows = await db`
      SELECT count(*)::int AS n FROM kid_sign_in_attempts
      WHERE key = ${l.key} AND created_at > now() - make_interval(secs => ${l.windowSeconds})
    `;
    if (Number((rows[0] as { n: number } | undefined)?.n ?? 0) >= l.max) return true;
  }
  return false;
}

export async function recordAttempts(keys: string[]) {
  const db = sql();
  for (const key of keys) await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${key})`;
}

/**
 * P126: claim-then-verify. overLimit (count) followed by recordAttempts (insert) is a check-then-act:
 * a burst of simultaneous requests all count before any of them records, so a limit of 10 let
 * 40 through. Here each request records its own attempt FIRST and then counts; a request proceeds
 * only if the count (its own row included) is within the limit. Of any set of simultaneous requests
 * the last to record sees all the others, so no more than `max` can proceed.
 * A request that is over the limit removes its own rows (so being blocked never extends a lock),
 * and `release()` removes them again for an attempt that turns out to be fine (a correct class code).
 */
export async function claimAttempts(limits: Limit[]): Promise<{ over: boolean; release: () => Promise<void> }> {
  const db = sql();
  const ids: string[] = [];
  const drop = async () => {
    if (ids.length) await db`DELETE FROM kid_sign_in_attempts WHERE id = ANY(${ids}::uuid[])`;
  };
  for (const l of limits) {
    const r = await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${l.key}) RETURNING id::text AS id`;
    const id = (r[0] as { id?: string } | undefined)?.id;
    if (id) ids.push(id);
  }
  for (const l of limits) {
    const rows = await db`
      SELECT count(*)::int AS n FROM kid_sign_in_attempts
      WHERE key = ${l.key} AND created_at > now() - make_interval(secs => ${l.windowSeconds})
    `;
    if (Number((rows[0] as { n: number } | undefined)?.n ?? 0) > l.max) {
      await drop();
      return { over: true, release: async () => {} };
    }
  }
  return { over: false, release: drop };
}

/**
 * P113: attempts older than a day are never counted (the longest window is one day), so they
 * can go. Called on a share of sign-ins so the table stays small without a cron job.
 * Never throws: a failed clean-up must not block a sign-in.
 */
export const PRUNE_SHARE = 0.1;
export async function pruneOldAttempts(force = false) {
  if (!force && Math.random() >= PRUNE_SHARE) return;
  try {
    await sql()`DELETE FROM kid_sign_in_attempts WHERE created_at < now() - interval '1 day'`;
  } catch (err) {
    console.error("prune kid_sign_in_attempts failed", err instanceof Error ? err.message : err);
  }
}
