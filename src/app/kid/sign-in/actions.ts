"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { pinsMatch, setKidSession, clearKidSession } from "@/lib/kid-auth";

async function clientIp() {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for") ?? h.get("x-real-ip") ?? "unknown";
  return forwarded.split(",")[0].trim();
}

export async function signInKid(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const pin = String(formData.get("pin") ?? "").trim();
  const familyCode = String(formData.get("family_code") ?? "").trim().toUpperCase();
  const claimCode = String(formData.get("claim_code") ?? "").trim().toUpperCase();
  const next = String(formData.get("next") ?? "");
  if (!name || !pin) redirect("/kid/sign-in?error=missing");

  const db = sql();
  const ipKey = `ip:${await clientIp()}`;

  const recent = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${ipKey}
      AND created_at > now() - interval '15 minutes'
  `;
  if (Number((recent[0] as { n: number } | undefined)?.n ?? 0) >= 20) {
    redirect("/kid/sign-in?error=locked");
  }

  async function fail(extraKey?: string) {
    await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${ipKey})`;
    if (extraKey) {
      await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${extraKey})`;
    }
    redirect("/kid/sign-in?error=no");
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

  async function wrongPin(childId: string, extraKey: string) {
    await db`
      UPDATE children
      SET failed_signins = failed_signins + 1,
          locked_until = CASE
            WHEN failed_signins + 1 >= 10 THEN now() + interval '1 hour'
            ELSE locked_until
          END
      WHERE id = ${childId}::uuid
    `;
    await fail(extraKey);
  }

  // Teen fallback: claim code + name + pin, unclaimed account
  if (!familyCode) {
    if (!claimCode) await fail();
    const claimKey = `claim:${claimCode}`;
    await checkCap(claimKey);
    const teens = await db`
      SELECT id::text AS id, pin_hash
      FROM children
      WHERE claim_code = ${claimCode}
        AND household_id IS NULL
        AND pin_hash IS NOT NULL
        AND lower(display_name) = lower(${name})
      LIMIT 1
    `;
    const teen = teens[0] as { id: string; pin_hash: string } | undefined;
    if (!teen) { await fail(claimKey); return; }

    const state = await db`
      UPDATE children
      SET failed_signins = CASE
            WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 0
            ELSE failed_signins
          END,
          locked_until = CASE
            WHEN locked_until <= now() THEN NULL
            ELSE locked_until
          END
      WHERE id = ${teen.id}::uuid
      RETURNING failed_signins, locked_until
    `;
    const lock = state[0] as { failed_signins: number; locked_until: string | null } | undefined;
    if (lock?.locked_until && new Date(lock.locked_until).getTime() > Date.now()) {
      redirect("/kid/sign-in?error=locked");
    }
    if (!pinsMatch(pin, teen.pin_hash)) await wrongPin(teen.id, claimKey);

    await db`
      UPDATE children SET failed_signins = 0, locked_until = NULL WHERE id = ${teen.id}::uuid
    `;
    await setKidSession(teen.id);
    redirect(`/kid/${teen.id}`);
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
    LIMIT 1
  `;
  const kid = kids[0] as { id: string; pin_hash: string } | undefined;
  if (!kid) { await fail(famKey); return; }

  const state = await db`
    UPDATE children
    SET failed_signins = CASE
          WHEN locked_until IS NOT NULL AND locked_until <= now() THEN 0
          ELSE failed_signins
        END,
        locked_until = CASE
          WHEN locked_until <= now() THEN NULL
          ELSE locked_until
        END
    WHERE id = ${kid.id}::uuid
    RETURNING failed_signins, locked_until
  `;
  const lock = state[0] as { failed_signins: number; locked_until: string | null } | undefined;
  if (lock?.locked_until && new Date(lock.locked_until).getTime() > Date.now()) {
    redirect("/kid/sign-in?error=locked");
  }
  if (!pinsMatch(pin, kid.pin_hash)) await wrongPin(kid.id, famKey);

  await db`
    UPDATE children SET failed_signins = 0, locked_until = NULL WHERE id = ${kid.id}::uuid
  `;
  await setKidSession(kid.id);
  const dest = next.startsWith(`/kid/${kid.id}`) ? next : `/kid/${kid.id}`;
  redirect(dest);
}

export async function signOutKid() {
  await clearKidSession();
  redirect("/kid/sign-in");
}
