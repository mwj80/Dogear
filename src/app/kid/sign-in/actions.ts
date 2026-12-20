"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { pinsMatch, setKidSession, clearKidSession } from "@/lib/kid-auth";
import { pruneOldAttempts, claimAttempts } from "@/lib/rate-limit";
import { readFamilyDevice } from "@/lib/family-device";
import { isUuid } from "@/lib/ids";
import { safeKidPath, carriedNextQuery } from "@/lib/kid-path";
import { ipGate, fail, checkCap, clearLockAlways, reserveAttempt, wrongPin, clearLockOnSuccess, type PinLockBack } from "@/lib/pin-lock";
import { oneLine } from "@/lib/form-text";

async function clientIp() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "unknown";
  return forwarded.split(",")[0].trim();
}

// P210: longest text each sign-in field can hold (the form's maxLength is 40, 6 and 4; the PIN limit leaves
// room for older PINs).
const SIGN_IN_NAME_MAX = 40;
const SIGN_IN_FAMILY_CODE_MAX = 6;
const SIGN_IN_PIN_MAX = 12;

const plainBack: PinLockBack = (code) => `/kid/sign-in?error=${code}`;
/** P149: wrong PINs on a remembered family device are counted on the device, not against the
 *  kid's account lock. 10 tries in an hour, then this device must wait (the kid is not locked
 *  out of other places, and a stranger's lock can't shut this device out). */
const DEVICE_PIN_TRIES = 10;
const DEVICE_PIN_WINDOW_SECONDS = 3600;

async function devicePinGate(deviceId: string, back: PinLockBack) {
  const claim = await claimAttempts([
    { key: `devpin:${deviceId}`, max: DEVICE_PIN_TRIES, windowSeconds: DEVICE_PIN_WINDOW_SECONDS }
  ]);
  if (claim.over) redirect(back("locked"));
  return claim;
}

function deviceForHousehold(
  device: { deviceId: string; householdId: string } | null,
  householdId: string | null | undefined
): { deviceId: string; householdId: string } | null {
  return device && householdId && device.householdId === householdId ? device : null;
}



export async function signInKid(formData: FormData) {
  const name = oneLine(formData.get("name"));
  const pin = String(formData.get("pin") ?? "").trim();
  const familyCode = oneLine(formData.get("family_code")).toUpperCase();
  const next = String(formData.get("next") ?? "");
  // P525: a kid who signed in with the family code (the "No username yet?" section) got that section back closed
  // after an error, so the family code box they had used was hidden. Mark those errors with &fc=1 so the page reopens it.
  const fcQ = familyCode ? "&fc=1" : "";
  if (!name || !pin) redirect("/kid/sign-in?error=missing" + fcQ);

  const db = sql();
  // P316: a wrong PIN keeps the book link (if any) on the way back to the form.
  const nextQ = carriedNextQuery(next);
  const back: PinLockBack = (code) => `${plainBack(code)}${fcQ}${nextQ}`;
  const ipKey = `ip:${await clientIp()}`;
  await pruneOldAttempts();
  await ipGate(db, ipKey, back);

  // P210: the sign-in form allows a name of 40 characters, a family code of 6 and a PIN of 4. The name and
  // family code are written into the attempts table as part of the lock keys, so longer text was stored
  // (twice per try, for a day) for anyone who posted it. Longer text can never match an account: it counts
  // as a wrong try for this address and gets the same answer as any other wrong name.
  if (name.length > SIGN_IN_NAME_MAX || familyCode.length > SIGN_IN_FAMILY_CODE_MAX || pin.length > SIGN_IN_PIN_MAX) {
    return fail(db, ipKey, back);
  }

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
      await setKidSession(user.id, user.pin_hash);
      const dest = safeKidPath(user.id, next);
      redirect(dest);
    }

    const attemptNo = await reserveAttempt(db, user.id, back);
    if (!pinsMatch(pin, user.pin_hash)) await wrongPin(db, ipKey, back, user.id, userKey, attemptNo);

    await clearLockOnSuccess(db, user.id, back);
    await setKidSession(user.id, user.pin_hash);
    const dest = safeKidPath(user.id, next);
    redirect(dest);
  }

  const famKey = `fam:${familyCode}`;
  const house = await db`
    SELECT id FROM households WHERE family_code = ${familyCode} LIMIT 1
  `;
  const householdId = (house[0] as { id: string } | undefined)?.id;
  // P270: the per-code cap (30 wrong tries an hour) is checked only when this browser is NOT a remembered device
  // of this family. Anyone who knows the code can use up that cap; the family's own remembered device must still
  // work when a kid types the family code by hand (it has its own 10-per-hour PIN cap below, like P149).
  // Same answer for an unknown code as before; the per-address gate above still applies to everyone.
  const rememberedHere = deviceForHousehold(await readFamilyDevice(), householdId);
  if (!rememberedHere) await checkCap(db, famKey, back);
  if (!householdId) return fail(db, ipKey, back, famKey);

  // P545 (Matt, Dec 15): an older name saved with a double space (or a space at either end) never matched what the
  // kid typed. Runs of plain spaces count as one, on both sides; an exact match still wins. Nothing else is loosened.
  const spacedName = name.replace(/ {2,}/g, " ").trim();
  const kids = await db`
    SELECT id::text AS id, pin_hash
    FROM children
    WHERE household_id = ${householdId}::uuid
      AND lower(regexp_replace(btrim(display_name, ' '), ' {2,}', ' ', 'g')) = lower(${spacedName})
      AND pin_hash IS NOT NULL
      AND username IS NULL
    ORDER BY (lower(display_name) = lower(${name})) DESC, created_at, id
    LIMIT 1
  `;
  const kid = kids[0] as { id: string; pin_hash: string } | undefined;
  if (!kid) return fail(db, ipKey, back, famKey);

  const remembered = rememberedHere;
  if (remembered) {
    const claim = await devicePinGate(remembered.deviceId, back);
    if (!pinsMatch(pin, kid.pin_hash)) return fail(db, ipKey, back, `dev:${remembered.deviceId}`);
    await claim.release();
    await clearLockAlways(db, kid.id);
    await db`UPDATE family_devices SET last_used_at = now() WHERE id = ${remembered.deviceId}::uuid`;
    await setKidSession(kid.id, kid.pin_hash);
    const dest = safeKidPath(kid.id, next);
    redirect(dest);
  }

  const attemptNo = await reserveAttempt(db, kid.id, back);
  if (!pinsMatch(pin, kid.pin_hash)) await wrongPin(db, ipKey, back, kid.id, famKey, attemptNo);

  await clearLockOnSuccess(db, kid.id, back);
  await setKidSession(kid.id, kid.pin_hash);
  const dest = safeKidPath(kid.id, next);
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
  const next = String(formData.get("next") ?? "");
  const device = await readFamilyDevice();
  if (!device) redirect("/kid/sign-in?error=device");
  if (!isUuid(childId)) redirect("/kid/sign-in");
  const nextQ = carriedNextQuery(next); // P316
  const back: PinLockBack = (code) => `/kid/sign-in?kid=${childId}&error=${code}${nextQ}`;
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
  await setKidSession(kid.id, kid.pin_hash);
  redirect(safeKidPath(kid.id, next));
}

export async function signOutKid() {
  await clearKidSession();
  // P261: /signed-out removes the books stored in this browser, then opens /kid/sign-in.
  redirect("/signed-out?to=kid");
}
