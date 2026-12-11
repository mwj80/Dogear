"use server";

import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { isUuid } from "@/lib/ids";
import { DEVICE_COOKIE, DEVICE_MAX_AGE, MAX_DEVICES_PER_FAMILY, deviceTokenHash, newDeviceToken, pruneRevokedDevices, readFamilyDevice } from "@/lib/family-device";
import { oneLine } from "@/lib/form-text";

async function householdId() {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  return household.household_id as string;
}

/** P138: remember this browser as a shared family device (kids tap their picture, then PIN). */
export async function rememberDevice(formData: FormData) {
  const hid = await householdId();
  await ensureSchema();
  await pruneRevokedDevices();
  const db = sql();
  const label = oneLine(formData.get("label")).slice(0, 40) || "Family device";

  const current = await readFamilyDevice();
  if (current && current.householdId === hid) redirect("/parent/kid/new?device=on");

  const token = newDeviceToken();
  const made = await db`
    INSERT INTO family_devices (household_id, token_hash, label)
    VALUES (${hid}::uuid, ${deviceTokenHash(token)}, ${label})
    RETURNING id::text AS id
  `;
  const id = (made[0] as { id: string }).id;
  // Count after inserting, so simultaneous clicks can't go over the limit (the extra one removes itself).
  const n = await db`SELECT count(*)::int AS n FROM family_devices WHERE household_id = ${hid}::uuid AND revoked_at IS NULL`;
  if (Number((n[0] as { n: number }).n) > MAX_DEVICES_PER_FAMILY) {
    await db`DELETE FROM family_devices WHERE id = ${id}::uuid`;
    fail("/parent/kid/new", `You can remember up to ${MAX_DEVICES_PER_FAMILY} devices. Forget one first.`);
  }
  const store = await cookies();
  store.set(DEVICE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: DEVICE_MAX_AGE
  });
  revalidatePath("/parent/kid/new");
  redirect("/parent/kid/new?device=on");
}

/** P138: forget a remembered device (this one or any other of the family's). */
export async function forgetDevice(formData: FormData) {
  const hid = await householdId();
  await ensureSchema();
  await pruneRevokedDevices();
  const deviceId = String(formData.get("device_id") ?? "");
  if (!isUuid(deviceId)) fail("/parent/kid/new", "Device not found");
  await sql()`
    UPDATE family_devices SET revoked_at = now()
    WHERE id = ${deviceId}::uuid AND household_id = ${hid}::uuid AND revoked_at IS NULL
  `;
  const current = await readFamilyDevice().catch(() => null);
  const store = await cookies();
  if (!current || current.deviceId === deviceId) store.set(DEVICE_COOKIE, "", { path: "/", maxAge: 0 });
  revalidatePath("/parent/kid/new");
  redirect("/parent/kid/new?device=off");
}
