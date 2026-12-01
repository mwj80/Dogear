"use server";

import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { pinsMatch, setKidSession, clearKidSession } from "@/lib/kid-auth";

export async function signInKid(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const pin = String(formData.get("pin") ?? "").trim();
  const familyCode = String(formData.get("family_code") ?? "").trim().toUpperCase();
  const next = String(formData.get("next") ?? "");
  if (!name || !pin) redirect("/kid/sign-in?error=missing");

  const db = sql();
  await ensureSchema();

  // Unclaimed teen fallback: claim code + name + pin
  if (!familyCode) {
    const teens = await db`
      SELECT id::text AS id, pin_hash, claim_code
      FROM children
      WHERE lower(display_name) = lower(${name})
        AND household_id IS NULL
        AND pin_hash IS NOT NULL
        AND claim_code IS NOT NULL
    `;
    const match = (teens as { id: string; pin_hash: string }[]).find((r) => pinsMatch(pin, r.pin_hash));
    if (!match) redirect("/kid/sign-in?error=no");
    await setKidSession(match.id);
    redirect(`/kid/${match.id}`);
  }

  const house = await db`
    SELECT id FROM households WHERE family_code = ${familyCode} LIMIT 1
  `;
  const householdId = (house[0] as { id: string } | undefined)?.id;
  if (!householdId) redirect("/kid/sign-in?error=no");

  const kids = await db`
    SELECT id::text AS id, pin_hash, COALESCE(failed_signins, 0) AS failed_signins,
           locked_until
    FROM children
    WHERE household_id = ${householdId}::uuid
      AND lower(display_name) = lower(${name})
      AND pin_hash IS NOT NULL
    LIMIT 1
  `;
  const kid = kids[0] as
    | { id: string; pin_hash: string; failed_signins: number; locked_until: string | null }
    | undefined;
  if (!kid) redirect("/kid/sign-in?error=no");

  if (kid.locked_until && new Date(kid.locked_until).getTime() > Date.now()) {
    redirect("/kid/sign-in?error=locked");
  }

  if (!pinsMatch(pin, kid.pin_hash)) {
    const fails = kid.failed_signins + 1;
    if (fails >= 10) {
      await db`
        UPDATE children
        SET failed_signins = 0, locked_until = now() + interval '1 hour'
        WHERE id = ${kid.id}::uuid
      `;
    } else {
      await db`
        UPDATE children SET failed_signins = ${fails} WHERE id = ${kid.id}::uuid
      `;
    }
    redirect("/kid/sign-in?error=no");
  }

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
