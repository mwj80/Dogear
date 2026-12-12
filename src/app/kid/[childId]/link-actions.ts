"use server";

import { kidSecret } from "@/lib/kid-secret";
import { createHmac, randomInt } from "crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { isUuid } from "@/lib/ids";
import { readKidSession } from "@/lib/kid-auth";
import { claimAttempts } from "@/lib/rate-limit";

// P133: a teen without a family makes a one-time code for a parent to link them. 10 characters from a
// 32-character alphabet (50 bits), shown to the teen once, stored only as a keyed hash, valid 24 hours,
// single use. Making a new code cancels the teen's unused one.
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LINK_COOKIE = "lit_link"; // also read by the kid page

function linkHash(code: string) {
  return createHmac("sha256", `link:${kidSecret()}`).update(code).digest("hex");
}

export async function createLinkCode(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  if (!isUuid(childId)) redirect("/kid/sign-in");
  const session = await readKidSession();
  if (session !== childId) redirect(`/kid/sign-in?next=${encodeURIComponent(`/kid/${childId}`)}`);
  await ensureSchema();
  const db = sql();

  const kids = await db`
    SELECT 1 FROM children
    WHERE id = ${childId}::uuid AND household_id IS NULL AND pin_hash IS NOT NULL
    LIMIT 1
  `;
  if (!kids[0]) redirect(`/kid/${childId}`);

  const limit = await claimAttempts([{ key: `linkgen:${childId}`, max: 10, windowSeconds: 86400 }]);
  if (limit.over) redirect(`/kid/${childId}?link=limit`);

  let code = "";
  for (let i = 0; i < 10; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  await db`DELETE FROM parent_link_codes WHERE child_id = ${childId}::uuid AND used_at IS NULL`;
  await db`
    INSERT INTO parent_link_codes (child_id, code_hash, expires_at)
    VALUES (${childId}::uuid, ${linkHash(code)}, now() + interval '24 hours')
  `;
  // The plain code is never stored. It rides in a short-lived cookie in the teen's own browser so the
  // page can show it after the redirect (not in the URL, so it stays out of history and logs).
  const store = await cookies();
  store.set(LINK_COOKIE, `${childId}.${code}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 15 * 60
  });
  redirect(`/kid/${childId}?link=new`);
}
