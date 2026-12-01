"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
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
  await ensureSchema();
  const ipKey = `ip:${await clientIp()}`;

  const recent = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${ipKey}
      AND created_at > now() - interval '15 minutes'
  `;
  if (Number((recent[0] as { n: number } | undefined)?.n ?? 0) >= 20) {
    redirect("/kid/sign-in?error=locked");
  }

  async function fail() {
    await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${ipKey})`;
    redirect("/kid/sign-in?error=no");
  }

  // Teen fallback: claim code + name + pin, unclaimed account
  if (!familyCode) {
    if (!claimCode) await fail();
    const teens = await db`
      SELECT id::text AS id, pin_hash, COALESCE(failed_signins, 0) AS failed_signins, locked_until
      FROM children
      WHERE claim_code = ${claimCode}
        AND household_id IS NULL
        AND pin_hash IS NOT NULL
        AND lower(display_name) = lower(${name})
      LIMIT 1
    `;
    const teen = teens[0] as
      | { id: string; pin_hash: string; failed_signins: number; locked_until: string | null }
      | undefined;
    if (!teen) { await fail(); return; }
    if (teen.locked_until && new Date(teen.locked_until).getTime() > Date.now()) {
      redirect("/kid/sign-in?error=locked");
    }
    if (!pinsMatch(pin, teen.pin_hash)) {
      const fails = teen.failed_signins + 1;
      if (fails >= 10) {
        await db`UPDATE children SET failed_signins = 0, locked_until = now() + interval '1 hour' WHERE id = ${teen.id}::uuid`;
      } else {
        await db`UPDATE children SET failed_signins = ${fails} WHERE id = ${teen.id}::uuid`;
      }
      await fail();
    }
    await db`UPDATE children SET failed_signins = 0, locked_until = NULL WHERE id = ${teen.id}::uuid`;
    await setKidSession(teen.id);
    redirect(`/kid/${teen.id}`);
  }

  const house = await db`
    SELECT id FROM households WHERE family_code = ${familyCode} LIMIT 1
  `;
  const householdId = (house[0] as { id: string } | undefined)?.id;
  if (!householdId) { await fail(); return; }

  const kids = await db`
    SELECT id::text AS id, pin_hash, COALESCE(failed_signins, 0) AS failed_signins, locked_until
    FROM children
    WHERE household_id = ${householdId}::uuid
      AND lower(display_name) = lower(${name})
      AND pin_hash IS NOT NULL
    LIMIT 1
  `;
  const kid = kids[0] as
    | { id: string; pin_hash: string; failed_signins: number; locked_until: string | null }
    | undefined;
  if (!kid) { await fail(); return; }

  if (kid.locked_until && new Date(kid.locked_until).getTime() > Date.now()) {
    redirect("/kid/sign-in?error=locked");
  }

  if (!pinsMatch(pin, kid.pin_hash)) {
    const fails = kid.failed_signins + 1;
    if (fails >= 10) {
      await db`UPDATE children SET failed_signins = 0, locked_until = now() + interval '1 hour' WHERE id = ${kid.id}::uuid`;
    } else {
      await db`UPDATE children SET failed_signins = ${fails} WHERE id = ${kid.id}::uuid`;
    }
    await fail();
  }

  await db`UPDATE children SET failed_signins = 0, locked_until = NULL WHERE id = ${kid.id}::uuid`;
  await setKidSession(kid.id);
  const dest = next.startsWith(`/kid/${kid.id}`) ? next : `/kid/${kid.id}`;
  redirect(dest);
}

export async function signOutKid() {
  await clearKidSession();
  redirect("/kid/sign-in");
}
