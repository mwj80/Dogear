"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { randomInt } from "crypto";
import { sql } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { ensureSchema } from "@/lib/ensure-schema";
import { giveStarterBooks } from "@/lib/starter-books";
import { hashPin, setKidSession } from "@/lib/kid-auth";
import { clientIp, claimAttempts } from "@/lib/rate-limit";

const KID_CREATE_PER_IP_PER_DAY = 30;

function newClaimCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  for (let i = 0; i < 6; i++) code += alphabet[randomInt(alphabet.length)];
  return code;
}

export async function createKidAccount(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim().slice(0, 40);
  const pin = String(formData.get("pin") ?? "").trim();
  const ageRaw = String(formData.get("age") ?? "").trim();
  const age = Number(ageRaw);
  if (!name || pin.length < 4 || !Number.isFinite(age)) {
    redirect("/kid/create?error=missing");
  }
  if (age < 13) {
    redirect("/kid/create?error=young");
  }
  await ensureSchema();
  const db = sql();

  // P109: self-registration is limited per IP per day (a classroom sharing one IP still fits);
  // every attempt that gets this far counts, so the "name taken" answer can't be used to list names.
  const createKey = `kidcreate:ip:${await clientIp()}`;
  // P126: recorded before it is counted, so simultaneous sign-ups cannot all pass the check.
  const claim = await claimAttempts([{ key: createKey, max: KID_CREATE_PER_IP_PER_DAY, windowSeconds: 86400 }]);
  if (claim.over) {
    redirect("/kid/create?error=limit");
  }

  const existing = await db`
    SELECT id FROM children
    WHERE lower(display_name) = lower(${name}) AND pin_hash IS NOT NULL
    LIMIT 1
  `;
  if (existing[0]) {
    redirect("/kid/create?error=taken");
  }

  const claimCode = newClaimCode();
  const created = await db`
    INSERT INTO children (display_name, pin_hash, claim_code, household_id, age)
    VALUES (${name}, ${hashPin(pin)}, ${claimCode}, NULL, ${age})
    RETURNING id::text AS id
  `;
  const childId = (created[0] as { id: string }).id;
  // P126: two sign-ups with the same name at the same instant both pass the check above. Each one now
  // looks again after inserting; if another account with the name exists, it removes its own and
  // answers "taken" (at worst both back out and one retries). Names must be unique for sign-in.
  const clash = await db`
    SELECT id FROM children
    WHERE lower(display_name) = lower(${name}) AND pin_hash IS NOT NULL AND id <> ${childId}::uuid
    LIMIT 1
  `;
  if (clash[0]) {
    await db`DELETE FROM children WHERE id = ${childId}::uuid`;
    redirect("/kid/create?error=taken");
  }

  await giveStarterBooks(childId, "self");

  await setKidSession(childId);
  redirect(`/kid/${childId}?created=1`);
}

export async function claimKid(formData: FormData) {
  const { auth } = await import("@clerk/nextjs/server");
  const { ensureHousehold } = await import("@/lib/ensure-household");
  const { clerkIdentity } = await import("@/lib/clerk-identity");
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const code = String(formData.get("claim_code") ?? "").trim().toUpperCase();
  if (!code) redirect("/parent/classes?claim=missing");

  const db = sql();
  const attempts = await db`
    SELECT count(*)::int AS n FROM kid_sign_in_attempts
    WHERE key = ${`claim:${userId}`}
      AND created_at > now() - interval '1 hour'
  `;
  if (Number((attempts[0] as { n: number } | undefined)?.n ?? 0) >= 10) {
    redirect("/parent/classes?claim=locked");
  }
  await db`INSERT INTO kid_sign_in_attempts (key) VALUES (${`claim:${userId}`})`;
  const kids = await db`
    SELECT id, display_name FROM children
    WHERE claim_code = ${code} AND household_id IS NULL
    LIMIT 1
  `;
  if (!kids[0]) redirect("/parent/classes?claim=bad");
  const kid = kids[0] as { id: string; display_name: string };

  await db`
    UPDATE children
    SET household_id = ${household.household_id}::uuid, claim_code = NULL
    WHERE id = ${kid.id}::uuid
  `;
  try {
    await sendEmail({
      to: email,
      subject: "LitLoot: kid claimed",
      text: `You claimed ${kid.display_name}. They now have rewards access.`
    });
  } catch (e) {
    console.error("claim email failed", e);
  }
  revalidatePath("/parent/classes");
  redirect(`/parent/classes?claim=ok&name=${encodeURIComponent(kid.display_name)}`);
}
