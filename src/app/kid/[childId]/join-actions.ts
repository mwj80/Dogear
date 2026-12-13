"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { auth } from "@clerk/nextjs/server";
import { ensureSchema } from "@/lib/ensure-schema";
import { assertKidAccess } from "@/lib/kid-auth";
import { sendEmail } from "@/lib/email";
import { grantFreeAssignmentBooks } from "@/lib/assignment-books";
import { clientIp, claimAttempts } from "@/lib/rate-limit";
import { isUuid } from "@/lib/ids";
import { NOTICE_NAME_MAX, noticeName, escapeHtml } from "@/lib/notice-text";
import { normalizeClassCode } from "@/lib/class-code";

export async function joinClassAsKid(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  const code = normalizeClassCode(formData.get("code"));
  if (!childId || !code) {
    redirect(`/kid/${childId}?join=missing`);
  }
  await assertKidAccess(childId);
  await ensureSchema();
  const db = sql();

  // P109: class codes can't be guessed without limit: wrong codes are counted per kid and per IP.
  const ip = await clientIp();
  const kidKey = `classjoin:kid:${childId}`, ipKey = `classjoin:ip:${ip}`;
  // P126: the attempt is recorded before it is counted (claimAttempts), so a simultaneous burst cannot
  // all pass the check; a correct code gives its attempt back below.
  const claim = await claimAttempts([{ key: kidKey, max: 10, windowSeconds: 3600 }, { key: ipKey, max: 30, windowSeconds: 3600 }]);
  if (claim.over) {
    redirect(`/kid/${childId}?join=locked`);
  }

  const classes = await db`
    SELECT id, name FROM classes WHERE code = ${code} LIMIT 1
  `;
  if (!classes[0]) {
    redirect(`/kid/${childId}?join=bad`);
  }
  await claim.release();
  const klass = classes[0] as { id: string; name: string };

  const kids = await db`
    SELECT id, display_name, household_id
    FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  if (!kids[0]) {
    redirect(`/kid/${childId}?join=bad`);
  }
  const kid = kids[0] as { id: string; display_name: string; household_id: string };

  const enrolled = await db`
    INSERT INTO enrollments (class_id, child_id)
    VALUES (${klass.id}::uuid, ${kid.id}::uuid)
    ON CONFLICT DO NOTHING
    RETURNING child_id
  `;
  const newlyEnrolled = enrolled.length > 0;

  await grantFreeAssignmentBooks(kid.id, klass.id);

  if (kid.household_id && newlyEnrolled) {
    // P184: the class name is the teacher's text; show parents a short plain one-line version.
    const shownClass = noticeName(klass.name);
    // P248: the kid typed their own display name; it gets the same cleaning before parents see it.
    const shownKid = noticeName(kid.display_name, NOTICE_NAME_MAX, "Your child");
    await db`
      INSERT INTO parent_notices (household_id, message)
      VALUES (
        ${kid.household_id}::uuid,
        ${`${shownKid} joined the class “${shownClass}” using the class code.`}
      )
    `;
    try {
      const parent = await db`
        SELECT u.email FROM users u
        JOIN households h ON h.parent_user_id = u.id
        WHERE h.id = ${kid.household_id}::uuid
        LIMIT 1
      `;
      const to = (parent[0] as { email?: string } | undefined)?.email;
      if (to) {
        await sendEmail({
          to,
          subject: "LitLoot: class joined",
          text: `${shownKid} joined the class “${shownClass}”.`,
          html: `<p>${escapeHtml(shownKid)} joined the class “${escapeHtml(shownClass)}”.</p>`
        });
      }
    } catch (e) {
      console.error("class join email failed", e);
    }
  }

  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath(`/kid/${childId}`);
  // P203: the kid page looks the class up from this id (a class this kid is enrolled in); no name text in the URL.
  // P424: a kid already in the class was told "Joined X. Your parent has been notified." though nothing changed and
  // no notice was sent; that case now says the kid is already in the class.
  if (!newlyEnrolled) redirect(`/kid/${childId}?join=already&class=${klass.id}`);
  redirect(`/kid/${childId}?join=ok&class=${klass.id}`);
}

export async function dismissNotice(formData: FormData) {
  const noticeId = String(formData.get("notice_id") ?? "");
  if (!noticeId) return;
  if (!isUuid(noticeId)) return;
  const { userId } = await auth();
  if (!userId) return;
  const db = sql();
  await db`
    UPDATE parent_notices n
    SET dismissed = true
    FROM households h
    JOIN users u ON u.id = h.parent_user_id
    WHERE n.id = ${noticeId}::uuid
      AND n.household_id = h.id
      AND u.clerk_user_id = ${userId}
  `;
  revalidatePath("/parent");
}
