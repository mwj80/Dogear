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

// P132: teens who sign up on their own pick a username (sign-in is username + PIN).
// 3-20 characters: letters, numbers, underscore; stored lower-case, unique case-insensitively.
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const RESERVED_USERNAMES = new Set(["admin", "administrator", "litloot", "support", "moderator", "teacher", "parent", "root", "staff"]);
const BLOCKED_USERNAME_PARTS = ["fuck", "shit", "bitch", "cunt", "nigg", "fag", "porn", "sex", "dick", "cock", "pussy", "slut", "whore", "rape", "nazi", "penis", "vagina", "anal", "cum"];

function usernameProblem(raw: string): "missing" | "uformat" | "ublocked" | null {
  const u = raw.trim().toLowerCase();
  if (!u) return "missing";
  if (!USERNAME_RE.test(u)) return "uformat";
  if (RESERVED_USERNAMES.has(u) || BLOCKED_USERNAME_PARTS.some((w) => u.includes(w))) return "ublocked";
  return null;
}

function isUniqueViolation(e: unknown) {
  const code = (e as { code?: string } | null)?.code;
  return code === "23505" || /duplicate key|unique/i.test(e instanceof Error ? e.message : String(e));
}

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
  const usernameRaw = String(formData.get("username") ?? "");
  if (!name || pin.length < 4 || !Number.isFinite(age)) {
    redirect("/kid/create?error=missing");
  }
  if (age < 13) {
    redirect("/kid/create?error=young");
  }
  const uProblem = usernameProblem(usernameRaw);
  if (uProblem) redirect(`/kid/create?error=${uProblem}`);
  const username = usernameRaw.trim().toLowerCase();
  // Usernames are seen by others (classes, parents); keep real names out of them.
  const plainName = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (plainName && username.replace(/_/g, "") === plainName) redirect("/kid/create?error=urealname");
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
  const uTaken = await db`SELECT 1 FROM children WHERE lower(username) = ${username} LIMIT 1`;
  if (uTaken[0]) redirect("/kid/create?error=utaken");

  // The claim code stays for now (a parent still claims a teen with it); the unique index on
  // lower(username) settles two simultaneous sign-ups that picked the same username.
  const claimCode = newClaimCode();
  let created: Record<string, unknown>[];
  try {
    created = await db`
      INSERT INTO children (display_name, pin_hash, claim_code, household_id, age, username)
      VALUES (${name}, ${hashPin(pin)}, ${claimCode}, NULL, ${age}, ${username})
      RETURNING id::text AS id
    `;
  } catch (e) {
    if (isUniqueViolation(e)) redirect("/kid/create?error=utaken");
    throw e;
  }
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
