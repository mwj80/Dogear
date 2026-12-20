"use server";

import { kidSecret } from "@/lib/kid-secret";
import { createHmac } from "crypto";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { hashPin, setKidSession } from "@/lib/kid-auth";
import { pinProblem } from "@/lib/pin";
import { clientIp, claimAttempts } from "@/lib/rate-limit";
import { clip, oneLine } from "@/lib/form-text";

/** P135: a kid uses a one-time reset code (made by an admin) with their username to pick a new PIN.
 *  The code is used up in one atomic statement (only if unused, not replaced and unexpired, and only for
 *  that username's account). Tries are limited per IP and per username with the claim-then-verify limiter,
 *  and every wrong answer looks the same, so the form doesn't tell whether a username exists. */
export async function resetPinWithCode(formData: FormData) {
  const uname = clip(oneLine(formData.get("username")).toLowerCase(), 40); // P402: never cut an emoji in half
  const code = String(formData.get("code") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const pin = String(formData.get("pin") ?? "").trim();
  const pin2 = String(formData.get("pin2") ?? "").trim();
  if (!uname || !code || !pin) redirect("/kid/forgot-pin?error=missing");
  if (pin !== pin2) redirect("/kid/forgot-pin?error=pin");
  const pinIssue = pinProblem(pin);
  if (pinIssue === "digits") redirect("/kid/forgot-pin?error=pin");
  if (pinIssue) redirect("/kid/forgot-pin?error=easy");
  await ensureSchema();
  const db = sql();

  const limit = await claimAttempts([
    { key: `pinresetip:${await clientIp()}`, max: 20, windowSeconds: 3600 },
    { key: `pinresetuser:${uname}`, max: 10, windowSeconds: 3600 }
  ]);
  if (limit.over) redirect("/kid/forgot-pin?error=locked");
  // P218: reset codes are 10 characters; longer text can't match and isn't hashed (it still counted as a try above).
  if (code.length > 16) redirect("/kid/forgot-pin?error=bad");

  const kids = await db`SELECT id::text AS id FROM children WHERE lower(username) = ${uname} LIMIT 1`;
  const childId = (kids[0] as { id: string } | undefined)?.id;
  if (!childId) redirect("/kid/forgot-pin?error=bad");

  const hash = createHmac("sha256", `pinreset:${kidSecret()}`).update(code).digest("hex");
  const used = await db`
    UPDATE pin_reset_codes SET used_at = now()
    WHERE child_id = ${childId}::uuid AND code_hash = ${hash}
      AND used_at IS NULL AND canceled_at IS NULL AND expires_at > now()
    RETURNING id
  `;
  if (!used[0]) redirect("/kid/forgot-pin?error=bad");

  const newPinHash = hashPin(pin);
  // A correct reset code also ends a PIN lock (an admin vouched for this kid).
  await db`
    UPDATE children SET pin_hash = ${newPinHash}, failed_signins = 0, locked_until = NULL
    WHERE id = ${childId}::uuid
  `;
  await limit.release();
  await setKidSession(childId, newPinHash);
  // P465: confirm the new PIN on Kid Home, the same message as a PIN change ("PIN saved. ...").
  redirect(`/kid/${childId}?pin=changed`);
}
