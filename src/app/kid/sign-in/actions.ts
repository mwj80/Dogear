"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { pinsMatch, setKidSession, clearKidSession } from "@/lib/kid-auth";
import { pruneOldAttempts, claimAttempts } from "@/lib/rate-limit";
import { readFamilyDevice } from "@/lib/family-device";

async function clientIp() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "unknown";
  return forwarded.split(",")[0].trim();
}

type Db = ReturnType<typeof sql>;
type Back = (code: string) => string;
const plainBack: Back = (code) => `/kid/sign-in?error=${code}`;
/** P149: wrong PINs on a remembered family device are counted on the device, not against the
 *  kid's account lock. 10 tries in an hour, then this device must wait (the kid is not locked
 *  out of other places, and a stranger's lock can't shut this device out). */
const DEVICE_PIN_TRIES = 10;
const DEVICE_PIN_WINDOW_SECONDS = 3600;

async function devicePinGate(deviceId: string, back: Back) {
  const claim = await claimAttempts([
    { key: `devpin:${deviceId}`, max: DEVICE_PIN_TRIES, windowSeconds: DEVICE_PIN_WINDOW_SECONDS }
  ]);
  if (claim.over) redirect(back("locked"));
  return claim;
}

async function clearLockAlways(db: Db, childId: string) {
  await db`UPDATE children SET failed_signins = 0, locked_until = NULL WHERE id = ${childId}::uuid`;
}

function deviceForHousehold(
  device: { deviceId: string; householdId: string } | null,
  householdId: string | null | undefined
): { deviceId: string; householdId: string } | null {
  return device && householdId && device.householdId === householdId ? device : null;
}



/** Per-IP gate: 20 failed sign-ins per 15 minutes (unchanged). */
async function ipGate(db: Db, ipKey: string, back: Back) {
  const recent = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${ipKey}
      AND created_at > now() - interval '15 minutes'
  `;
  if (Number((recent[0] as { n: number } | undefined)?.n ?? 0) >= 20) {
    redirect(back("locked"));
  }
}

async function fail(db: Db, ipKey: string, back: Back, extraKey?: string, errorCode = "no"): Promise<never> {
  await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${ipKey})`;
  if (extraKey) {
    await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${extraKey})`;
  }
  redirect(back(errorCode));
}

async function checkCap(db: Db, key: string, back: Back) {
  const rows = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${key}
      AND created_at > now() - interval '1 hour'
  `;
  if (Number((rows[0] as { n: number } | undefined)?.n ?? 0) >= 30) {
    redirect(back("locked"));
  }
}

// P126: an attempt slot is taken BEFORE the PIN is compared, in one atomic statement. The old order
// (look at the lock, compare the PIN, then count the failure) let a burst of simultaneous guesses all
// pass the lock check before any failure was counted, so one burst could try hundreds of PINs. Now at
// most 10 attempts can ever hold a slot between locks; the 10th wrong one sets the 1-hour lock, and a
// correct PIN clears the count (clearLockOnSuccess). neon() HTTP has no multi-statement
// transaction, so the reservation, the expired-lock reset and the cap are all this one statement.
// Returns the attempt number (1-10) or redirects when the kid is locked.
async function reserveAttempt(db: Db, childId: string, back: Back): Promise<number> {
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
    redirect(back("locked"));
  }
  return Number(row.failed_signins);
}

async function wrongPin(db: Db, ipKey: string, back: Back, childId: string, extraKey: string, attemptNo: number): Promise<never> {
  if (attemptNo >= 10) {
    await db`
      UPDATE children SET locked_until = now() + interval '1 hour'
      WHERE id = ${childId}::uuid AND (locked_until IS NULL OR locked_until <= now())
    `;
    redirect(back("locked"));
  }
  return fail(db, ipKey, back, extraKey);
}

async function clearLockOnSuccess(db: Db, childId: string, back: Back) {
  const cleared = await db`
    UPDATE children
    SET failed_signins = 0, locked_until = NULL
    WHERE id = ${childId}::uuid
      AND (locked_until IS NULL OR locked_until <= now())
    RETURNING id
  `;
  if (!cleared[0]) redirect(back("locked"));
}

export async function signInKid(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const pin = String(formData.get("pin") ?? "").trim();
  const familyCode = String(formData.get("family_code") ?? "").trim().toUpperCase();
  const next = String(formData.get("next") ?? "");
  if (!name || !pin) redirect("/kid/sign-in?error=missing");

  const db = sql();
  const back = plainBack;
  const ipKey = `ip:${await clientIp()}`;
  await pruneOldAttempts();
  await ipGate(db, ipKey, back);

  // P136: every kid with a username signs in with username + PIN (family code blank). The family code +
  // name path below only works for kids who don't have a username yet (until their parent picks one).
  // P132: same protections as the family path: the per-IP count above, a per-username cap, and the
  // per-account attempt slot taken atomically before the PIN is compared (P127).
  if (!familyCode) {
    const uname = name.toLowerCase();
    const userKey = `user:${uname}`;
    await checkCap(db, userKey, back);
    const users = await db`
      SELECT id::text AS id, pin_hash, household_id::text AS household_id
      FROM children
      WHERE lower(username) = ${uname}
        AND pin_hash IS NOT NULL
      LIMIT 1
    `;
    const user = users[0] as { id: string; pin_hash: string; household_id: string | null } | undefined;
    if (!user) return fail(db, ipKey, back, userKey);

    // P149: a remembered device for this kid's family skips the account lock, so a stranger who
    // locked the username from elsewhere can't shut the family out of their own iPad. Wrong PINs
    // on the device still have their own 10-per-hour cap (and the per-IP gate above still applies).
    const remembered = deviceForHousehold(await readFamilyDevice(), user.household_id);
    if (remembered) {
      const claim = await devicePinGate(remembered.deviceId, back);
      if (!pinsMatch(pin, user.pin_hash)) return fail(db, ipKey, back, `dev:${remembered.deviceId}`);
      await claim.release();
      await clearLockAlways(db, user.id);
      await db`UPDATE family_devices SET last_used_at = now() WHERE id = ${remembered.deviceId}::uuid`;
      await setKidSession(user.id);
      const dest = next.startsWith(`/kid/${user.id}`) ? next : `/kid/${user.id}`;
      redirect(dest);
    }

    const attemptNo = await reserveAttempt(db, user.id, back);
    if (!pinsMatch(pin, user.pin_hash)) await wrongPin(db, ipKey, back, user.id, userKey, attemptNo);

    await clearLockOnSuccess(db, user.id, back);
    await setKidSession(user.id);
    const dest = next.startsWith(`/kid/${user.id}`) ? next : `/kid/${user.id}`;
    redirect(dest);
  }

  const famKey = `fam:${familyCode}`;
  await checkCap(db, famKey, back);

  const house = await db`
    SELECT id FROM households WHERE family_code = ${familyCode} LIMIT 1
  `;
  const householdId = (house[0] as { id: string } | undefined)?.id;
  if (!householdId) return fail(db, ipKey, back, famKey);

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
  if (!kid) return fail(db, ipKey, back, famKey);

  const remembered = deviceForHousehold(await readFamilyDevice(), householdId);
  if (remembered) {
    const claim = await devicePinGate(remembered.deviceId, back);
    if (!pinsMatch(pin, kid.pin_hash)) return fail(db, ipKey, back, `dev:${remembered.deviceId}`);
    await claim.release();
    await clearLockAlways(db, kid.id);
    await db`UPDATE family_devices SET last_used_at = now() WHERE id = ${remembered.deviceId}::uuid`;
    await setKidSession(kid.id);
    const dest = next.startsWith(`/kid/${kid.id}`) ? next : `/kid/${kid.id}`;
    redirect(dest);
  }

  const attemptNo = await reserveAttempt(db, kid.id, back);
  if (!pinsMatch(pin, kid.pin_hash)) await wrongPin(db, ipKey, back, kid.id, famKey, attemptNo);

  await clearLockOnSuccess(db, kid.id, back);
  await setKidSession(kid.id);
  const dest = next.startsWith(`/kid/${kid.id}`) ? next : `/kid/${kid.id}`;
  redirect(dest);
}

/** P138/P149: on a device a parent chose to remember, a kid taps their picture and enters only their PIN.
 *  The device cookie only narrows the choice to that family's kids. The PIN is still checked, the per-IP
 *  gate still applies, and wrong PINs on this device have their own 10-per-hour cap. The account lock
 *  (10 wrong PINs, then 1 hour) is skipped here, so a stranger can't lock the family out of their iPad;
 *  a correct PIN on this device also clears that lock. */
export async function signInDeviceKid(formData: FormData) {
  const childId = String(formData.get("kid_id") ?? "");
  const pin = String(formData.get("pin") ?? "").trim();
  const device = await readFamilyDevice();
  if (!device) redirect("/kid/sign-in?error=device");
  if (!/^[0-9a-f-]{36}$/i.test(childId)) redirect("/kid/sign-in");
  const back: Back = (code) => `/kid/sign-in?kid=${childId}&error=${code}`;
  if (!pin) redirect(back("missing"));

  const db = sql();
  const ipKey = `ip:${await clientIp()}`;
  await pruneOldAttempts();
  await ipGate(db, ipKey, back);
  const devKey = `dev:${device.deviceId}`;

  const kids = await db`
    SELECT id::text AS id, pin_hash
    FROM children
    WHERE id = ${childId}::uuid
      AND household_id = ${device.householdId}::uuid
      AND pin_hash IS NOT NULL
    LIMIT 1
  `;
  const kid = kids[0] as { id: string; pin_hash: string } | undefined;
  if (!kid) redirect("/kid/sign-in");

  // P149: do not take an account-lock slot. A stranger's 10 wrong PINs (or a lock already running)
  // must not shut this device out. Wrong PINs here use the per-device cap; the per-IP gate still applies.
  const claim = await devicePinGate(device.deviceId, back);
  if (!pinsMatch(pin, kid.pin_hash)) return fail(db, ipKey, back, devKey);
  await claim.release();
  await clearLockAlways(db, kid.id);
  await db`UPDATE family_devices SET last_used_at = now() WHERE id = ${device.deviceId}::uuid`;
  await setKidSession(kid.id);
  redirect(`/kid/${kid.id}`);
}

export async function signOutKid() {
  await clearKidSession();
  redirect("/kid/sign-in");
}
