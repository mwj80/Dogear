import { sql } from "@/lib/db";
import { redirect } from "next/navigation";

/**
 * P126/P127/P154: the per-account PIN lock and the per-IP gate, shared by kid sign-in and a
 * teen changing their PIN. An attempt slot is taken BEFORE the PIN is compared, so a burst
 * cannot slip through. Ten wrong tries lock the account for an hour; a correct PIN clears it.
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
    await db`
      UPDATE children SET locked_until = now() + interval '1 hour'
      WHERE id = ${childId}::uuid AND locked_until IS NULL AND failed_signins >= 10
    `;
    redirect(back("locked"));
  }
  return Number(row.failed_signins);
}

export async function wrongPin(db: Db, ipKey: string, back: PinLockBack, childId: string, extraKey: string, attemptNo: number): Promise<never> {
  if (attemptNo >= 10) {
    await db`
      UPDATE children SET locked_until = now() + interval '1 hour'
      WHERE id = ${childId}::uuid AND (locked_until IS NULL OR locked_until <= now())
    `;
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
