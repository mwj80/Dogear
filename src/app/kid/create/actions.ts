"use server";

import { kidSecret } from "@/lib/kid-secret";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createHmac } from "crypto";
import { sql } from "@/lib/db";
import { sendEmail } from "@/lib/email";
import { NOTICE_NAME_MAX, noticeName } from "@/lib/notice-text";
import { ensureSchema } from "@/lib/ensure-schema";
import { giveStarterBooks } from "@/lib/starter-books";
import { hashPin, setKidSession } from "@/lib/kid-auth";
import { pinProblem } from "@/lib/pin";
import { clientIp, claimAttempts } from "@/lib/rate-limit";
import { MAX_KIDS_PER_HOUSEHOLD } from "@/lib/payout-rules";
import { displayNameProblem, isUniqueViolation, normalizeUsername, usernameHeld, usernameProblem } from "@/lib/username";
import { clip, oneLine } from "@/lib/form-text";

const KID_CREATE_PER_IP_PER_DAY = 30;

// P132/P136: username rules are shared with parent-added kids (src/lib/username.ts).

/** P218: the oldest age the sign-up form will take (the form itself stops at 18; this only guards the column). */
const MAX_SIGN_UP_AGE = 120;

export async function createKidAccount(formData: FormData) {
  const name = clip(oneLine(formData.get("name")), 40);
  const pin = String(formData.get("pin") ?? "").trim();
  const pin2 = String(formData.get("pin2") ?? "").trim();
  const ageRaw = String(formData.get("age") ?? "").trim();
  const age = Number(ageRaw);
  const usernameRaw = String(formData.get("username") ?? "");
  // P218: a whole number of years (the form takes a whole number; "13.5" or "1e12" ended in a database error page).
  // P475 (Matt, Dec 14): only the name blank, and the PIN, age and username otherwise fine: say "Enter a name."
  if (
    !name && pin && pin === pin2 && !pinProblem(pin) && Number.isInteger(age) && age >= 13 && age <= MAX_SIGN_UP_AGE &&
    !usernameProblem(usernameRaw, "Kid")
  ) {
    redirect("/kid/create?error=noname");
  }
  if (!name || !pin || !Number.isInteger(age) || age > MAX_SIGN_UP_AGE) {
    redirect("/kid/create?error=missing");
  }
  // P151: type the PIN twice, same as Add a kid, so a typo doesn't make an account the teen can't open.
  if (pin !== pin2) redirect("/kid/create?error=mismatch");
  const pinIssue = pinProblem(pin);
  if (pinIssue === "digits") redirect("/kid/create?error=pin");
  if (pinIssue) redirect("/kid/create?error=easy");
  if (age < 13) {
    redirect("/kid/create?error=young");
  }
  // P348: the name is shown to teachers and classmates, so it gets the same rude-word check as the username.
  if (displayNameProblem(name)) redirect("/kid/create?error=nameblocked");
  // Usernames are seen by others (classes, parents); keep real names out of them.
  const uProblem = usernameProblem(usernameRaw, name);
  if (uProblem) redirect(`/kid/create?error=${uProblem}`);
  const username = normalizeUsername(usernameRaw);
  await ensureSchema();
  const db = sql();

  // P109: self-registration is limited per IP per day (a classroom sharing one IP still fits);
  // every attempt that gets this far counts, so the "username taken" answer can't be used to list usernames fast.
  const createKey = `kidcreate:ip:${await clientIp()}`;
  // P126: recorded before it is counted, so simultaneous sign-ups cannot all pass the check.
  const claim = await claimAttempts([{ key: createKey, max: KID_CREATE_PER_IP_PER_DAY, windowSeconds: 86400 }]);
  if (claim.over) {
    redirect("/kid/create?error=limit");
  }

  const uTaken = await db`SELECT 1 FROM children WHERE lower(username) = ${username} LIMIT 1`;
  if (uTaken[0] || (await usernameHeld(db, username))) redirect("/kid/create?error=utaken");

  // P133: no claim code any more (a parent links a teen with a one-time code the teen makes on their
  // page). The unique index on lower(username) settles two simultaneous sign-ups with the same username.
  const newPinHash = hashPin(pin);
  let created: Record<string, unknown>[];
  try {
    created = await db`
      INSERT INTO children (display_name, pin_hash, household_id, age, username)
      VALUES (${name}, ${newPinHash}, NULL, ${age}, ${username})
      RETURNING id::text AS id
    `;
  } catch (e) {
    if (isUniqueViolation(e)) redirect("/kid/create?error=utaken");
    throw e;
  }
  const childId = (created[0] as { id: string }).id;
  // P137: display names no longer have to be unique across all kids (sign-in is by username, and a
  // "name taken" answer told anyone whether a kid with that name had an account).

  await giveStarterBooks(childId, "self");

  await setKidSession(childId, newPinHash);
  redirect(`/kid/${childId}?created=1`);
}

/** P133: a parent links a family-less teen with the one-time code the teen made ("Link to a parent").
 *  The code is used up in one atomic statement (single use, unexpired); the teen is moved only if still
 *  without a family; the 10-kid cap is re-checked after the move (undone if over); and attempts are
 *  limited per parent and per IP with the claim-then-verify limiter (P126). */
export async function claimKid(formData: FormData) {
  const { auth } = await import("@clerk/nextjs/server");
  const { ensureHousehold } = await import("@/lib/ensure-household");
  const { clerkIdentity } = await import("@/lib/clerk-identity");
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const code = String(formData.get("link_code") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!code) redirect("/parent/classes?claim=missing");
  await ensureSchema();

  const db = sql();
  const limit = await claimAttempts([
    { key: `claim:${userId}`, max: 10, windowSeconds: 3600 },
    { key: `claimip:${await clientIp()}`, max: 30, windowSeconds: 3600 }
  ]);
  if (limit.over) redirect("/parent/classes?claim=locked");

  const hid = household.household_id;
  const before = await db`SELECT count(*)::int AS n FROM children WHERE household_id = ${hid}::uuid`;
  if (Number((before[0] as { n: number } | undefined)?.n ?? 0) >= MAX_KIDS_PER_HOUSEHOLD) {
    await limit.release();
    redirect("/parent/classes?claim=full");
  }

  const hash = createHmac("sha256", `link:${kidSecret()}`).update(code).digest("hex");
  const used = await db`
    UPDATE parent_link_codes
    SET used_at = now(), used_by_household = ${hid}::uuid
    WHERE code_hash = ${hash} AND used_at IS NULL AND expires_at > now()
    RETURNING child_id::text AS child_id
  `;
  const childId = (used[0] as { child_id?: string } | undefined)?.child_id;
  if (!childId) redirect("/parent/classes?claim=bad");

  // P408: the teen also takes the family's time zone (the oldest kid's, the same rule childTimeZone uses), so reading
  // days stay on the zone the family already uses. A teen account is usually older than the family's kids and has the
  // New York default, so before this a linked teen became the "oldest kid" and moved every kid's reading days to New
  // York (and a family that had just saved its zone could not change it back for 30 days). A family with no kids yet
  // keeps the teen's zone. The teen's previous zone is returned so the over-the-cap undo below can put it back.
  // P566: the move into the family takes the same per-family lock as Add kid (P564, key addkid:<family>), held for the
  // whole transaction, and only happens while the family has fewer than MAX_KIDS_PER_HOUSEHOLD kids, counted after the
  // lock. So teen links and kid adds to one family take turns and can never pass 10 together. (Before, the link moved
  // the teen in, re-counted, and undid the link when over, so links and adds at the same moment could all undo and
  // wrongly say the family was full.)
  const [, linked, moved] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${`addkid:${hid}`}))`,
    db`SELECT count(*)::int AS n FROM children WHERE household_id = ${hid}::uuid`,
    db`
      UPDATE children c
      SET household_id = ${hid}::uuid, linked_at = now(),
          timezone = COALESCE(
            (SELECT o.timezone FROM children o WHERE o.household_id = ${hid}::uuid ORDER BY o.created_at, o.id LIMIT 1),
            c.timezone
          )
      FROM (SELECT id, timezone AS prev_timezone FROM children WHERE id = ${childId}::uuid) prev
      WHERE c.id = ${childId}::uuid AND c.household_id IS NULL AND prev.id = c.id
        AND (SELECT count(*) FROM children WHERE household_id = ${hid}::uuid) < ${MAX_KIDS_PER_HOUSEHOLD}
      RETURNING c.display_name, prev.prev_timezone
    `
  ]);
  if (Number((linked as { n: number }[])[0]?.n ?? 0) >= MAX_KIDS_PER_HOUSEHOLD) {
    // Full when this link got its turn: the link code was marked used just above, so give it back (it stays valid
    // until it expires), the same undo the old over-the-cap path did.
    await db`UPDATE parent_link_codes SET used_at = NULL, used_by_household = NULL WHERE code_hash = ${hash}`;
    await limit.release();
    redirect("/parent/classes?claim=full");
  }
  const kid = (moved as unknown[])[0] as { display_name: string; prev_timezone: string | null } | undefined;
  if (!kid) redirect("/parent/classes?claim=bad");

  await limit.release(); // a successful link doesn't count against the parent
  // P236: a linked teen gets the family's books (and the family gets the starter books if it had none). This runs
  // only after the 10-kid check above has passed, so an undone link never shares anything.
  try {
    await giveStarterBooks(childId, "parent");
  } catch (e) {
    console.error("family books for linked teen failed", e);
  }

  // P248: the teen chose their display name; the parent's email gets the same cleaning as class names (P184).
  try {
    await sendEmail({
      to: email,
      subject: "LitLoot: teen linked",
      text: `You linked ${noticeName(kid.display_name, NOTICE_NAME_MAX, "your teen")} to your family. They now have rewards access.`
    });
  } catch (e) {
    console.error("claim email failed", e);
  }
  revalidatePath("/parent/classes");
  redirect(`/parent/classes?claim=ok&kid=${childId}`);
}
