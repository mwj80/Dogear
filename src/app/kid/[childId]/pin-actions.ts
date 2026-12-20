"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isUuid } from "@/lib/ids";
import { hashPin, pinsMatch, readKidSession, setKidSession } from "@/lib/kid-auth";
import { pinProblem } from "@/lib/pin";
import { clientIp, pruneOldAttempts } from "@/lib/rate-limit";
import { ipGate, reserveAttempt, wrongPin } from "@/lib/pin-lock";

/**
 * P154: a teen (signed up on their own, still unlinked or later linked to a parent) may change
 * their PIN from their own signed-in page. Family kids a parent added are out of scope — the
 * parent already sets their PIN. Wrong current-PIN tries use the same claim-then-verify account
 * lock and per-IP gate as sign-in, so this is not a new brute-force path. A successful change
 * stores the new hash (which ends other sessions, because cookies are tied to the PIN) and
 * issues a fresh cookie for this browser so the teen stays signed in.
 */
function backTo(childId: string, code: string) {
  return `/kid/${childId}?pin=${code}`;
}

function isTeen(kid: { household_id: string | null; linked_at: string | null }) {
  return !kid.household_id || !!kid.linked_at;
}

/** Only accept a change that was posted from this site (same host check as kid sign-out). */
async function assertSameOrigin(childId: string) {
  const h = await headers();
  const origin = h.get("origin");
  if (!origin) return;
  let ok = false;
  try {
    ok = new URL(origin).host === (h.get("x-forwarded-host") ?? h.get("host"));
  } catch {
    ok = false;
  }
  if (!ok) redirect(backTo(childId, "forbidden"));
}

export async function changeMyPin(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  const current = String(formData.get("current_pin") ?? "").trim();
  const pin = String(formData.get("pin") ?? "").trim();
  const pin2 = String(formData.get("pin2") ?? "").trim();
  if (!isUuid(childId)) redirect("/kid/sign-in");
  const session = await readKidSession();
  if (session !== childId) redirect(`/kid/sign-in?next=${encodeURIComponent(`/kid/${childId}`)}`);
  await assertSameOrigin(childId);

  if (!current || !pin) redirect(backTo(childId, "missing"));
  // Typo / policy problems on the new PIN must not use a lock slot.
  if (pin !== pin2) redirect(backTo(childId, "mismatch"));
  const pinIssue = pinProblem(pin);
  if (pinIssue === "digits") redirect(backTo(childId, "pin"));
  if (pinIssue) redirect(backTo(childId, "easy"));
  if (current === pin) redirect(backTo(childId, "same"));

  await ensureSchema();
  const db = sql();
  const rows = await db`
    SELECT pin_hash, household_id::text AS household_id, linked_at::text AS linked_at
    FROM children
    WHERE id = ${childId}::uuid
    LIMIT 1
  `;
  const kid = rows[0] as { pin_hash: string | null; household_id: string | null; linked_at: string | null } | undefined;
  if (!kid || !kid.pin_hash || !isTeen(kid)) redirect(`/kid/${childId}`);

  const back = (code: string) => backTo(childId, code);
  const ipKey = `ip:${await clientIp()}`;
  await pruneOldAttempts();
  await ipGate(db, ipKey, back);

  const attemptNo = await reserveAttempt(db, childId, back);
  if (!pinsMatch(current, kid.pin_hash)) await wrongPin(db, ipKey, back, childId, `pinchange:${childId}`, attemptNo);

  const newHash = hashPin(pin);
  const updated = await db`
    UPDATE children
    SET pin_hash = ${newHash}, failed_signins = 0, locked_until = NULL
    WHERE id = ${childId}::uuid
      AND pin_hash = ${kid.pin_hash}
      AND (locked_until IS NULL OR locked_until <= now())
    RETURNING id
  `;
  if (!updated[0]) redirect(back("locked"));
  await setKidSession(childId, newHash);
  revalidatePath(`/kid/${childId}`);
  redirect(backTo(childId, "changed"));
}
