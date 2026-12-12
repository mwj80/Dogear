import { kidSecret } from "./kid-secret";
import { createHmac, randomBytes } from "crypto";
import { cookies } from "next/headers";
import { sql } from "./db";

/**
 * P138: "Remember this device". A signed-in parent marks a shared family device; it gets a random
 * token in an httpOnly cookie, and only a keyed hash of the token is stored (family_devices). On that
 * device the kid sign-in page shows the family's kids as pictures to tap, then asks only for the PIN.
 * A parent can forget any device (revoked_at), which stops the token at once.
 */
export const DEVICE_COOKIE = "lit_device";
export const DEVICE_MAX_AGE = 60 * 60 * 24 * 180;
export const MAX_DEVICES_PER_FAMILY = 10;
/** P153: forgotten devices are dropped this many days after they were revoked. Active ones are never removed. */
export const REVOKED_DEVICE_KEEP_DAYS = 30;
const PRUNE_REVOKED_LIMIT = 50;

/** Drop forgotten devices older than REVOKED_DEVICE_KEEP_DAYS, at most PRUNE_REVOKED_LIMIT at a time.
 *  Safe to call from a parent page or when a device is remembered: never touches active rows
 *  (revoked_at IS NULL), and a failure is ignored so a cleanup miss cannot block sign-in. */
export async function pruneRevokedDevices() {
  try {
    const days = REVOKED_DEVICE_KEEP_DAYS;
    const cap = PRUNE_REVOKED_LIMIT;
    await sql()`
      DELETE FROM family_devices
      WHERE id IN (
        SELECT id FROM family_devices
        WHERE revoked_at IS NOT NULL
          AND revoked_at < now() - make_interval(days => ${days})
        LIMIT ${cap}
      )
    `;
  } catch (err) {
    console.error("prune revoked family devices failed", err instanceof Error ? err.message : err);
  }
}

export function deviceTokenHash(token: string) {
  return createHmac("sha256", `device:${kidSecret()}`).update(token).digest("hex");
}

export function newDeviceToken() {
  return randomBytes(32).toString("base64url");
}

/** The remembered device this browser holds, if the token is real and not forgotten. */
export async function readFamilyDevice(): Promise<{ deviceId: string; householdId: string } | null> {
  const store = await cookies();
  const token = store.get(DEVICE_COOKIE)?.value ?? "";
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
  try {
    const rows = await sql()`
      SELECT id::text AS id, household_id::text AS household_id
      FROM family_devices
      WHERE token_hash = ${deviceTokenHash(token)} AND revoked_at IS NULL
      LIMIT 1
    `;
    const row = rows[0] as { id: string; household_id: string } | undefined;
    return row ? { deviceId: row.id, householdId: row.household_id } : null;
  } catch {
    return null; // table not there yet: behave as an ordinary device
  }
}

/** A colour for a kid's picture circle (stable per kid). */
export function avatarColor(id: string) {
  const colors = ["#e57373", "#64b5f6", "#81c784", "#ffb74d", "#ba68c8", "#4db6ac", "#f06292", "#7986cb", "#a1887f", "#90a4ae"];
  let n = 0;
  for (const ch of id) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return colors[n % colors.length];
}
