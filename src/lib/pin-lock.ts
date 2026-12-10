import { sql } from "@/lib/db";
import { redirect } from "next/navigation";
import { sendEmail } from "@/lib/email";
import { NOTICE_NAME_MAX, escapeHtml, noticeName } from "@/lib/notice-text";

/**
 * P126/P127/P154: the per-account PIN lock and the per-IP gate, shared by kid sign-in and a
 * teen changing their PIN. An attempt slot is taken BEFORE the PIN is compared, so a burst
 * cannot slip through. Ten wrong tries lock the account for an hour; a correct PIN clears it.
 * P254 (Matt): the 3rd lock of the same kid in one New York day lasts 24 hours instead, and the parent is
 * emailed once that day. Locks 1 and 2 are unchanged (1 hour). The remembered-device sign-in still skips the
 * account lock (unchanged), so the family's own device keeps working.
 */
type Db = ReturnType<typeof sql>;
export type PinLockBack = (code: string) => string;

/** Per-IP gate: 20 failed sign-ins per 15 minutes (unchanged by decision). */
export async function ipGate(db: Db, ipKey: string, back: PinLockBack) {
  const recent = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${ipKey}
      AND created_at > now() - interval '15 minutes'
  `;
  if (Number((recent[0] as { n: number } | undefined)?.n ?? 0) >= 20) {
    redirect(back("locked"));
  }
}

export async function fail(db: Db, ipKey: string, back: PinLockBack, extraKey?: string, errorCode = "no"): Promise<never> {
  await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${ipKey})`;
  if (extraKey) {
    await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${extraKey})`;
  }
  redirect(back(errorCode));
}

export async function checkCap(db: Db, key: string, back: PinLockBack) {
  const rows = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${key}
      AND created_at > now() - interval '1 hour'
  `;
  if (Number((rows[0] as { n: number } | undefined)?.n ?? 0) >= 30) {
    redirect(back("locked"));
  }
}

export async function clearLockAlways(db: Db, childId: string) {
  await db`UPDATE children SET failed_signins = 0, locked_until = NULL WHERE id = ${childId}::uuid`;
}

/** Take an attempt slot atomically, or redirect when the kid is locked. Returns the attempt number (1-10). */
export async function reserveAttempt(db: Db, childId: string, back: PinLockBack): Promise<number> {
  const taken = await db`
    UPDATE children
    SET
      failed_signins = CASE
        WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 1
        ELSE failed_signins + 1
      END,
      locked_until = CASE
        WHEN locked_until IS NOT NULL AND locked_until <= now() THEN NULL
        ELSE locked_until
      END
    WHERE id = ${childId}::uuid
      AND (locked_until IS NULL OR locked_until <= now())
      AND (CASE WHEN locked_until IS NOT NULL THEN 0 ELSE failed_signins END) < 10
    RETURNING failed_signins
  `;
  const row = taken[0] as { failed_signins: number } | undefined;
  if (!row) {
    const set = await db`
      UPDATE children SET locked_until = now() + interval '1 hour'
      WHERE id = ${childId}::uuid AND locked_until IS NULL AND failed_signins >= 10
      RETURNING id
    `;
    if (set[0] && (await escalateRepeatedLock(db, childId))) redirect(back("locked24"));
    redirect(back((await isLongLock(db, childId)) ? "locked24" : "locked"));
  }
  return Number(row.failed_signins);
}

export async function wrongPin(db: Db, ipKey: string, back: PinLockBack, childId: string, extraKey: string, attemptNo: number): Promise<never> {
  if (attemptNo >= 10) {
    const set = await db`
      UPDATE children SET locked_until = now() + interval '1 hour'
      WHERE id = ${childId}::uuid AND (locked_until IS NULL OR locked_until <= now())
      RETURNING id
    `;
    if (set[0] && (await escalateRepeatedLock(db, childId))) redirect(back("locked24"));
    redirect(back("locked"));
  }
  return fail(db, ipKey, back, extraKey);
}

export async function clearLockOnSuccess(db: Db, childId: string, back: PinLockBack) {
  const cleared = await db`
    UPDATE children
    SET failed_signins = 0, locked_until = NULL
    WHERE id = ${childId}::uuid
      AND (locked_until IS NULL OR locked_until <= now())
    RETURNING id
  `;
  if (!cleared[0]) redirect(back("locked"));
}

/** P254: how many account locks in one New York day turn into a 24-hour lock. */
export const LOCKS_BEFORE_LONG_LOCK = 3;

/** True while this kid's lock is a long one (more than an hour left), so the page can say 24 hours. */
async function isLongLock(db: Db, childId: string): Promise<boolean> {
  try {
    const rows = await db`
      SELECT (locked_until > now() + interval '61 minutes') AS long
      FROM children WHERE id = ${childId}::uuid
    `;
    return !!(rows[0] as { long: boolean | null } | undefined)?.long;
  } catch {
    return false;
  }
}

/**
 * P254: called only by the request that just started a 1-hour lock (the lock UPDATEs above only match an
 * unlocked kid, so each lock is counted once). Notes the lock under `pinlock:<kid>` in the shared attempts table
 * and counts this kid's locks since midnight New York time. From the 3rd, the lock is made 24 hours; on the 3rd
 * exactly, the parent gets one email. Returns true when the lock is now 24 hours. Any failure here keeps the
 * 1-hour lock that is already set (never weaker than before).
 */
async function escalateRepeatedLock(db: Db, childId: string): Promise<boolean> {
  let count = 0;
  try {
    const key = `pinlock:${childId}`;
    await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${key})`;
    const rows = await db`
      SELECT count(*)::int AS n FROM kid_sign_in_attempts
      WHERE key = ${key}
        AND created_at >= (date_trunc('day', now() AT TIME ZONE 'America/New_York') AT TIME ZONE 'America/New_York')
    `;
    count = Number((rows[0] as { n: number } | undefined)?.n ?? 0);
    if (count < LOCKS_BEFORE_LONG_LOCK) return false;
    const set = await db`
      UPDATE children SET locked_until = now() + interval '24 hours'
      WHERE id = ${childId}::uuid AND locked_until IS NOT NULL AND locked_until > now()
      RETURNING display_name, household_id::text AS household_id, locked_until
    `;
    const kid = set[0] as { display_name: string | null; household_id: string | null; locked_until: string | Date } | undefined;
    if (!kid) return false;
    if (count === LOCKS_BEFORE_LONG_LOCK && kid.household_id) await tellParent(db, kid);
    return true;
  } catch (err) {
    console.error("pin lock escalation failed", err instanceof Error ? err.message : err);
    return false;
  }
}

async function tellParent(db: Db, kid: { display_name: string | null; household_id: string | null; locked_until: string | Date }) {
  // P248: the kid typed their own display name; clean it like the class-joined notice before a parent sees it.
  const shownKid = noticeName(kid.display_name, NOTICE_NAME_MAX, "Your child");
  let until = "";
  try {
    until = new Date(kid.locked_until).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "2-digit" }) + " ET";
  } catch {
    until = "";
  }
  const lead = `Someone entered the wrong PIN for ${shownKid} many times today, so their PIN sign-in is locked for 24 hours${until ? ` (until about ${until})` : ""}.`;
  const advice = "If this wasn't your child, pick a new PIN for them on your LitLoot parent page. A device you have remembered for your family can still sign them in.";
  try {
    await db`
      INSERT INTO parent_notices (household_id, message)
      VALUES (${kid.household_id}::uuid, ${`${lead} ${advice}`})
    `;
  } catch (err) {
    console.error("pin lock parent notice failed", err instanceof Error ? err.message : err);
  }
  try {
    const parent = await db`
      SELECT u.email FROM users u
      JOIN households h ON h.parent_user_id = u.id
      WHERE h.id = ${kid.household_id}::uuid
      LIMIT 1
    `;
    const to = (parent[0] as { email?: string } | undefined)?.email;
    if (to) {
      await sendEmail({
        to,
        subject: "LitLoot: sign-in locked after many wrong PINs",
        text: `${lead}\n\n${advice}`,
        html: `<p>${escapeHtml(lead)}</p><p>${escapeHtml(advice)}</p>`
      });
    }
  } catch (err) {
    console.error("pin lock parent email failed", err instanceof Error ? err.message : err);
  }
}
