"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { pinsMatch, setKidSession, clearKidSession } from "@/lib/kid-auth";
import { pruneOldAttempts } from "@/lib/rate-limit";

async function clientIp() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "unknown";
  return forwarded.split(",")[0].trim();
}

export async function signInKid(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const pin = String(formData.get("pin") ?? "").trim();
  const familyCode = String(formData.get("family_code") ?? "").trim().toUpperCase();
  const next = String(formData.get("next") ?? "");
  if (!name || !pin) redirect("/kid/sign-in?error=missing");

  const db = sql();
  const ipKey = `ip:${await clientIp()}`;
  await pruneOldAttempts();

  const recent = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${ipKey}
      AND created_at > now() - interval '15 minutes'
  `;
  if (Number((recent[0] as { n: number } | undefined)?.n ?? 0) >= 20) {
    redirect("/kid/sign-in?error=locked");
  }

  async function fail(extraKey?: string, errorCode = "no") {
    await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${ipKey})`;
    if (extraKey) {
      await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${extraKey})`;
    }
    redirect(`/kid/sign-in?error=${errorCode}`);
  }

  async function checkCap(key: string) {
    const rows = await db`
      SELECT count(*)::int AS n FROM kid_sign_in_attempts
      WHERE key = ${key}
        AND created_at > now() - interval '1 hour'
    `;
    if (Number((rows[0] as { n: number } | undefined)?.n ?? 0) >= 30) {
      redirect("/kid/sign-in?error=locked");
    }
  }

  // P126: an attempt slot is taken BEFORE the PIN is compared, in one atomic statement. The old order
  // (look at the lock, compare the PIN, then count the failure) let a burst of simultaneous guesses all
  // pass the lock check before any failure was counted, so one burst could try hundreds of PINs. Now at
  // most 10 attempts can ever hold a slot between locks; the 10th wrong one sets the 1-hour lock, and a
  // correct PIN clears the count (clearLockOnSuccess). neon() HTTP has no multi-statement
  // transaction, so the reservation, the expired-lock reset and the cap are all this one statement.
  // Returns the attempt number (1-10) or redirects when the kid is locked.
  async function reserveAttempt(childId: string): Promise<number> {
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
      // Ten attempts are already out (or a lock is running). Make sure a lock exists so this can't stick.
      await db`
        UPDATE children SET locked_until = now() + interval '1 hour'
        WHERE id = ${childId}::uuid AND locked_until IS NULL AND failed_signins >= 10
      `;
      redirect("/kid/sign-in?error=locked");
    }
    return Number(row.failed_signins);
  }

  async function wrongPin(childId: string, extraKey: string, attemptNo: number) {
    if (attemptNo >= 10) {
      await db`
        UPDATE children SET locked_until = now() + interval '1 hour'
        WHERE id = ${childId}::uuid AND (locked_until IS NULL OR locked_until <= now())
      `;
      redirect("/kid/sign-in?error=locked");
    }
    await fail(extraKey);
  }

  async function clearLockOnSuccess(childId: string) {
    const cleared = await db`
      UPDATE children
      SET failed_signins = 0, locked_until = NULL
      WHERE id = ${childId}::uuid
        AND (locked_until IS NULL OR locked_until <= now())
      RETURNING id
    `;
    if (!cleared[0]) redirect("/kid/sign-in?error=locked");
  }

  // P136: every kid with a username signs in with username + PIN (family code blank). The family code +
  // name path below only works for kids who don't have a username yet (until their parent picks one).
  // P132: teens sign in with username + PIN (family code blank). The old claim-code sign-in is gone
  // (all accounts were test data; every teen was given a username). Same protections as the family
  // path: the per-IP count above, a per-username cap, and the per-account attempt slot taken
  // atomically before the PIN is compared (P127).
  if (!familyCode) {
    const uname = name.toLowerCase();
    const userKey = `user:${uname}`;
    await checkCap(userKey);
    const users = await db`
      SELECT id::text AS id, pin_hash
      FROM children
      WHERE lower(username) = ${uname}
        AND pin_hash IS NOT NULL
      LIMIT 1
    `;
    const user = users[0] as { id: string; pin_hash: string } | undefined;
    if (!user) { await fail(userKey); return; }

    const attemptNo = await reserveAttempt(user.id);
    if (!pinsMatch(pin, user.pin_hash)) await wrongPin(user.id, userKey, attemptNo);

    await clearLockOnSuccess(user.id);
    await setKidSession(user.id);
    const dest = next.startsWith(`/kid/${user.id}`) ? next : `/kid/${user.id}`;
    redirect(dest);
  }

  const famKey = `fam:${familyCode}`;
  await checkCap(famKey);

  const house = await db`
    SELECT id FROM households WHERE family_code = ${familyCode} LIMIT 1
  `;
  const householdId = (house[0] as { id: string } | undefined)?.id;
  if (!householdId) { await fail(famKey); return; }

  const kids = await db`
    SELECT id::text AS id, pin_hash
    FROM children
    WHERE household_id = ${householdId}::uuid
      AND lower(display_name) = lower(${name})
      AND pin_hash IS NOT NULL
      AND username IS NULL
    LIMIT 1
  `;
  const kid = kids[0] as { id: string; pin_hash: string } | undefined;
  if (!kid) { await fail(famKey); return; }

  const attemptNo = await reserveAttempt(kid.id);
  if (!pinsMatch(pin, kid.pin_hash)) await wrongPin(kid.id, famKey, attemptNo);

  await clearLockOnSuccess(kid.id);
  await setKidSession(kid.id);
  const dest = next.startsWith(`/kid/${kid.id}`) ? next : `/kid/${kid.id}`;
  redirect(dest);
}

export async function signOutKid() {
  await clearKidSession();
  redirect("/kid/sign-in");
}
