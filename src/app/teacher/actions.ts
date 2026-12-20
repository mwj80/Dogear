"use server";

import { clientIp, claimAttempts } from "@/lib/rate-limit";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { requireTeacher } from "@/lib/teacher-access";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { newClassCode, normalizeClassCode } from "@/lib/class-code";
import { isUuid } from "@/lib/ids";
import { classKidIds, endClassBooks, endClassBooksForClasses, grantFreeAssignmentBooks, grantFreeBookToClass } from "@/lib/assignment-books";
import { requestFromApp } from "@/lib/nine-plus-server";
import { gutenbergChoiceId, importGutenbergBook } from "@/lib/gutenberg-import";
import { userImportKey } from "@/lib/import-cap";
import { clip, oneLine } from "@/lib/form-text";
import { childTimeZones } from "@/lib/family-time-zone";
import { dayIn } from "@/lib/today";

function requireUuid(value: string, back: string, label: string) {
  if (!isUuid(value)) fail(back, `${label} is not valid`);
}

function validDate(value: string | null) {
  if (!value) return true;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  // P178: a real calendar day (2026-02-31 or 2026-13-45 passed the pattern and then crashed the
  // ::date cast with an error page). Year 1 or later, as Postgres has no year 0.
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1 || mo < 1 || mo > 12 || d < 1) return false;
  const t = new Date(Date.UTC(2000, mo - 1, d));
  t.setUTCFullYear(y);
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

async function teacherOfUser() {
  return requireTeacher();
}

/** A teacher picked a Project Gutenberg hit ("gb:<id>"): put the book in LitLoot (or find the row already
 *  there) and return its id. Called only after the teacher has been shown to own the class or assignment. */
async function importGutenbergChoice(gutenbergId: number, back: string, teacherUserId: string) {
  await ensureSchema();
  // P321: no full-catalog books in the iPhone app (the search is off there too).
  if (await requestFromApp()) fail(back, "That book is not available here.");
  const result = await importGutenbergBook(gutenbergId, userImportKey(teacherUserId));
  if (!result.ok) fail(back, result.message);
  return result.bookId;
}

function dueDate(formData: FormData) {
  const value = String(formData.get("due_date") ?? "").trim();
  return value || null;
}

/** P365: said only "Enter a page count" when the number was 0, too big or not whole. The forms now also cap it at 10,000. */
const GOAL_PAGES_PROBLEM = "Goal pages must be a whole number from 1 to 10,000.";

/** P148 */
const MAX_CLASSES_PER_TEACHER = 50;
/** P209: assignments one class can hold (every kid in the class loads the whole list). */
const MAX_ASSIGNMENTS_PER_CLASS = 100;

export async function createClass(formData: FormData) {
  const teacher = await teacherOfUser();
  const name = clip(oneLine(formData.get("name")), 40);
  if (!name) fail("/teacher/class/new", "Enter a name.");
  await ensureSchema();
  const db = sql();
  // P148: a teacher account can have up to MAX_CLASSES_PER_TEACHER classes (each one takes a join code).
  const have = await db`SELECT count(*)::int AS n FROM classes WHERE teacher_user_id = ${teacher.user_id}::uuid`;
  if (Number((have[0] as { n: number } | undefined)?.n ?? 0) >= MAX_CLASSES_PER_TEACHER) {
    fail("/teacher/class/new", `You can have up to ${MAX_CLASSES_PER_TEACHER} classes. Remove one you no longer use, or contact support at admin@litloot.net.`);
  }
  const classCap = `You can have up to ${MAX_CLASSES_PER_TEACHER} classes. Remove one you no longer use, or contact support at admin@litloot.net.`;
  let inserted = false;
  let capped = false;
  for (let attempt = 0; attempt < 5 && !inserted; attempt++) {
    const code = newClassCode();
    try {
      // P219: the limit is checked inside the insert, under the teacher's row lock, so many saves at the same
      // moment cannot all pass the count above.
      const [, made] = await db.transaction([
        db`SELECT id FROM users WHERE id = ${teacher.user_id}::uuid FOR UPDATE`,
        db`
          INSERT INTO classes (teacher_user_id, name, code)
          SELECT ${teacher.user_id}::uuid, ${name}, ${code}
          WHERE (SELECT count(*) FROM classes WHERE teacher_user_id = ${teacher.user_id}::uuid) < ${MAX_CLASSES_PER_TEACHER}
          RETURNING id
        `
      ]);
      capped = !(made as unknown[])[0];
      inserted = true;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes("classes_code_unique")) throw err;
    }
  }
  if (capped) fail("/teacher/class/new", classCap);
  if (!inserted) fail("/teacher/class/new", "Could not create a join code. Try again.");
  revalidatePath("/teacher");
  revalidatePath("/parent");
  // P461: confirm the new class on the teacher dashboard (like "Class removed.").
  redirect("/teacher?created=class");
}

export async function renameClass(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const name = clip(oneLine(formData.get("name")), 40);
  // P426: a blank (spaces-only) new name used to bounce the teacher from the class page to the dashboard; stay on the class page.
  // P468 (Matt, Dec 14): a blank new name says "Enter a name."
  if (!name) fail(classId && isUuid(classId) ? "/teacher/class/" + classId + "/add" : "/teacher", "Enter a name.");
  if (!classId) fail("/teacher", "Class and name are required");
  requireUuid(classId, "/teacher", "Class");
  const db = sql();
  const renamed = (await db`
    UPDATE classes
    SET name = ${name}
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    RETURNING id
  `) as { id: string }[];
  revalidatePath("/teacher");
  revalidatePath("/parent");
  // P454 (Matt, Dec 14): confirm the rename on the class page.
  if (renamed[0]) redirect(`/teacher/class/${classId}/add?renamed=1`);
}

export async function removeClass(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  if (!classId) fail("/teacher", "Missing class");
  requireUuid(classId, "/teacher", "Class");
  const db = sql();
  // P238: the class's students lose its class copies (unless their family owns the book).
  const owned = await db`SELECT 1 FROM classes WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid LIMIT 1`;
  const kids = owned[0] ? await classKidIds(classId) : [];
  await db`
    DELETE FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
  `;
  await endClassBooks(kids);
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  // P433: say so on the dashboard (only a fixed word travels in the URL).
  redirect(owned[0] ? "/teacher?removed=class" : "/teacher");
}

export async function enrollKid(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const childId = String(formData.get("child_id") ?? "");
  if (!classId || !childId) fail(classId && isUuid(classId) ? `/teacher/class/${classId}/add` : "/teacher", "Class and kid are required");
  requireUuid(classId, "/teacher", "Class");
  requireUuid(childId, `/teacher/class/${classId}/add`, "Kid");
  const db = sql();
  const owned = await db`
    SELECT id FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!owned[0]) fail(`/teacher/class/${classId}/add`, "Class not found");
  const kid = await db`
    SELECT id FROM children
    WHERE id = ${childId}::uuid AND household_id = ${teacher.household_id}::uuid
    LIMIT 1
  `;
  if (!kid[0]) fail(`/teacher/class/${classId}/add`, "Kid not in this household");
  const enrolled = (await db`
    INSERT INTO enrollments (class_id, child_id)
    VALUES (${classId}::uuid, ${childId}::uuid)
    ON CONFLICT DO NOTHING
    RETURNING child_id
  `) as { child_id: string }[];
  await grantFreeAssignmentBooks(childId, classId);
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  // P454 (Matt, Dec 14): confirm on the class page, naming the kid from its id.
  if (enrolled[0]) redirect(`/teacher/class/${classId}/add?added=${childId}`);
  // P458 (Matt, Dec 14): a kid who was already in the class: say so on the class page, naming the kid from its id.
  redirect(`/teacher/class/${classId}/add?already=${childId}`);
}

export async function removeEnrollment(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const childId = String(formData.get("child_id") ?? "");
  if (!classId || !childId) fail(classId && isUuid(classId) ? `/teacher/class/${classId}/add` : "/teacher", "Class and kid are required");
  requireUuid(classId, "/teacher", "Class");
  requireUuid(childId, `/teacher/class/${classId}/add`, "Kid");
  const db = sql();
  const removed = (await db`
    DELETE FROM enrollments e
    USING classes cl
    WHERE e.class_id = ${classId}::uuid
      AND e.child_id = ${childId}::uuid
      AND e.class_id = cl.id
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
    RETURNING e.child_id
  `) as { child_id: string }[];
  // P571: also tidy the kids still in the class (it may have dropped below 3 families).
  await endClassBooksForClasses([classId], [childId]);
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  // P454 (Matt, Dec 14): confirm on the class page, naming the kid from its id.
  if (removed[0]) redirect(`/teacher/class/${classId}/add?removed=${childId}`);
}

export async function createAssignment(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const chosenBook = String(formData.get("book_id") ?? "");
  const gutenbergId = gutenbergChoiceId(chosenBook);
  let bookId = chosenBook;
  // P397 (Matt, Dec 12): a title over 60 characters used to be cut short without a word. It is now refused with the
  // message below. Length is counted in characters (code points), so an emoji counts as one, like clip keeps it whole.
  const title = oneLine(formData.get("title"));
  const goal = String(formData.get("goal") ?? "finish");
  const pages = Number(formData.get("pages") ?? 0);
  const due = dueDate(formData);
  const assignBack = classId && isUuid(classId) ? `/teacher/class/${classId}/assign` : "/teacher";
  // P477 (Matt, Dec 14): only the title blank, with a valid class and book: say "Enter a title."
  if (!title && classId && isUuid(classId) && bookId && (gutenbergId || isUuid(bookId))) fail(assignBack, "Enter a title.");
  if (!classId || !bookId || !title) fail(assignBack, "Class, book, and title are required");
  requireUuid(classId, "/teacher", "Class");
  if (!gutenbergId) requireUuid(bookId, assignBack, "Book");
  if ([...title].length > 60) fail(assignBack, "Title must be 60 characters or fewer");
  if (!validDate(due)) fail(assignBack, "Due date must be a real date (YYYY-MM-DD)");
  if (goal === "pages" && (!Number.isInteger(pages) || pages < 1 || pages > 10000)) fail(assignBack, GOAL_PAGES_PROBLEM);
  const db = sql();
  const owned = await db`
    SELECT id FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!owned[0]) fail(assignBack, "Class not found");
  // P544 (Matt, Dec 15): no new assignment that is already past due. "Today" follows the same rule as the teacher
  // dashboard's overdue heading (P368): the latest day among the enrolled kids' own time zones, or the New York day
  // when nobody is enrolled. Editing an existing assignment is not changed.
  if (due) {
    const zones = await childTimeZones(await classKidIds(classId));
    const days = [...zones.values()].map((zone) => dayIn(zone));
    const classToday = days.length ? days.reduce((a, b) => (b > a ? b : a)) : dayIn("America/New_York");
    if (due < classToday) fail(assignBack, "That due date has already passed. Pick today or a later date.");
  }
  // P209: a class holds a limited number of assignments (checked here before any book is imported, and again
  // inside the insert so two quick saves cannot pass it together).
  const tooMany = `A class can have up to ${MAX_ASSIGNMENTS_PER_CLASS} assignments. Remove one you no longer need first.`;
  const have = await db`SELECT count(*)::int AS n FROM assignments WHERE class_id = ${classId}::uuid`;
  if (Number((have[0] as { n: number } | undefined)?.n ?? 0) >= MAX_ASSIGNMENTS_PER_CLASS) fail(assignBack, tooMany);
  if (gutenbergId) bookId = await importGutenbergChoice(gutenbergId, assignBack, teacher.user_id);
  const type = goal === "pages" ? "total_pages" : "finish_book";
  const criteria = goal === "pages" ? JSON.stringify({ pages }) : "{}";
  // P559 (LIT-107 #1): saves to the same class take turns on a per-class lock held for the whole transaction, so the
  // count read by the insert sees every save that went before it. Two or three saves at the same moment could all pass
  // the count and take a class past the cap (99 + 3 gave 101).
  const [, createdRows] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${`assigncap:${classId}`}))`,
    db`
      INSERT INTO assignments (class_id, title, book_id, criteria_type, criteria_json, due_date)
      SELECT ${classId}::uuid, ${title}::text, ${bookId}::uuid, ${type}::text, ${criteria}::jsonb, ${due}::date
      WHERE (SELECT count(*) FROM assignments WHERE class_id = ${classId}::uuid) < ${MAX_ASSIGNMENTS_PER_CLASS}
      RETURNING id::text AS id
    `
  ]);
  if (!(createdRows as unknown[])[0]) fail(assignBack, tooMany);
  const createdId = ((createdRows as unknown[])[0] as { id?: string } | undefined)?.id ?? "";

  await grantFreeBookToClass(classId, bookId);

  revalidatePath("/teacher");
  revalidatePath("/kid");
  if (gutenbergId) revalidatePath(`/teacher/class/${classId}/assign`);
  // P163: land on that class's card on the teacher dashboard (the place that lists the class's
  // assignments), with the "Assignment X added." confirmation.
  // P200: the dashboard looks the title up from this id (this teacher's assignment); no title text in the URL.
  redirect(`/teacher?added=${createdId}#class-${classId}`);
}

export async function updateAssignment(formData: FormData) {
  const teacher = await teacherOfUser();
  const assignmentId = String(formData.get("assignment_id") ?? "");
  const chosenBook = String(formData.get("book_id") ?? "");
  const gutenbergId = gutenbergChoiceId(chosenBook);
  let bookId = chosenBook;
  // P397 (Matt, Dec 12): a title over 60 characters used to be cut short without a word. It is now refused with the
  // message below. Length is counted in characters (code points), so an emoji counts as one, like clip keeps it whole.
  const title = oneLine(formData.get("title"));
  const goal = String(formData.get("goal") ?? "finish");
  const pages = Number(formData.get("pages") ?? 0);
  const due = dueDate(formData);
  const editBack = assignmentId && isUuid(assignmentId) ? `/teacher/assignment/${assignmentId}/edit` : "/teacher";
  // P477 (Matt, Dec 14): only the title blank, with a valid assignment and book: say "Enter a title."
  if (!title && assignmentId && isUuid(assignmentId) && bookId && (gutenbergId || isUuid(bookId))) fail(editBack, "Enter a title.");
  if (!assignmentId || !bookId || !title) fail(editBack, "Assignment, book, and title are required");
  requireUuid(assignmentId, "/teacher", "Assignment");
  if (!gutenbergId) requireUuid(bookId, editBack, "Book");
  if ([...title].length > 60) fail(editBack, "Title must be 60 characters or fewer");
  if (!validDate(due)) fail(editBack, "Due date must be a real date (YYYY-MM-DD)");
  if (goal === "pages" && (!Number.isInteger(pages) || pages < 1 || pages > 10000)) fail(editBack, GOAL_PAGES_PROBLEM);
  const db = sql();
  const before = await db`
    SELECT a.book_id::text AS book_id, a.class_id::text AS class_id
    FROM assignments a
    JOIN classes cl ON cl.id = a.class_id
    WHERE a.id = ${assignmentId}::uuid
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  const prior = before[0] as { book_id: string; class_id: string } | undefined;
  if (gutenbergId) {
    if (!prior) fail(editBack, "Assignment not found");
    bookId = await importGutenbergChoice(gutenbergId, editBack, teacher.user_id);
  }
  const type = goal === "pages" ? "total_pages" : "finish_book";
  const criteria = goal === "pages" ? JSON.stringify({ pages }) : "{}";
  await db`
    UPDATE assignments a
    SET title = ${title},
        book_id = ${bookId}::uuid,
        criteria_type = ${type},
        criteria_json = ${criteria}::jsonb,
        due_date = ${due}::date
    FROM classes cl
    WHERE a.id = ${assignmentId}::uuid
      AND a.class_id = cl.id
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
  `;
  if (prior && (prior.book_id !== bookId || gutenbergId)) {
    await grantFreeBookToClass(prior.class_id, bookId);
    // P238: the old book's class copies leave (unless another assignment or the family still has it).
    if (prior.book_id !== bookId) await endClassBooks(await classKidIds(prior.class_id));
  }
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  redirect(`/teacher/assignment/${assignmentId}/edit?saved=1`);
}

export async function removeAssignment(formData: FormData) {
  const teacher = await teacherOfUser();
  const assignmentId = String(formData.get("assignment_id") ?? "");
  if (!assignmentId) fail("/teacher", "Missing assignment");
  requireUuid(assignmentId, "/teacher", "Assignment");
  const db = sql();
  const removed = (await db`
    DELETE FROM assignments a
    USING classes cl
    WHERE a.id = ${assignmentId}::uuid
      AND a.class_id = cl.id
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
    RETURNING a.class_id::text AS class_id
  `) as { class_id: string }[];
  // P238: class copies of that book leave the students' shelves (unless still assigned or owned by the family).
  if (removed[0]) await endClassBooks(await classKidIds(removed[0].class_id));
  revalidatePath("/teacher");
  revalidatePath("/kid");
  // P433: the teacher used to land on the dashboard with no word that the assignment was removed.
  redirect(removed[0] ? `/teacher?removed=assignment#class-${removed[0].class_id}` : "/teacher");
}

/** P244: makes the class's join code, or replaces it with a new one ("New join code"). The old code stops working at
 *  once (it is no longer stored anywhere); students already in the class stay enrolled (enrollments are not touched).
 *  Only the teacher who owns the class can do this. */
/** P272: new join codes per class per 24 hours (same as the family code, P258). */
const JOIN_CODE_ROTATIONS_PER_DAY = 5;

export async function createJoinCode(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const back = isUuid(classId) ? `/teacher/class/${classId}/add` : "/teacher";
  if (!classId) fail("/teacher", "Missing class");
  requireUuid(classId, "/teacher", "Class");
  const db = sql();
  // P257: whether the class had a code before, so the confirmation can say the old one stopped working.
  const before = (await db`
    SELECT code IS NOT NULL AS had_code FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `) as { had_code: boolean }[];
  // P272 (Matt): at most JOIN_CODE_ROTATIONS_PER_DAY new join codes per class in 24 hours, like the family code
  // (P258). The slot is taken only for the teacher's OWN class (checked above), so nobody can use up another
  // teacher's allowance, and it is given back when no code was made.
  if (!before[0]) return;
  const claim = await claimAttempts([
    { key: `joincode:${classId}`, max: JOIN_CODE_ROTATIONS_PER_DAY, windowSeconds: 86400 }
  ]);
  if (claim.over) {
    fail(back, `You can make a new join code for this class up to ${JOIN_CODE_ROTATIONS_PER_DAY} times a day. Try again tomorrow.`);
  }
  let made = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newClassCode();
    try {
      const rows = await db`
        UPDATE classes
        SET code = ${code}
        WHERE id = ${classId}::uuid
          AND teacher_user_id = ${teacher.user_id}::uuid
        RETURNING id
      `;
      made = !!rows[0];
      break;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes("classes_code_unique")) throw err;
    }
  }
  if (!made) {
    await claim.release();
    fail(back, "Could not make a new join code. Try again.");
  }
  revalidatePath("/teacher");
  revalidatePath(back);
  // P257: a one-line confirmation on the class page. Only a fixed word travels in the URL, never the code.
  if (made) redirect(`${back}?joincode=${before[0]?.had_code ? "new" : "made"}`);
}

/** Parent enters a class code to enroll one of their kids. */
export async function joinClassByCode(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const parent = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();
  const code = normalizeClassCode(formData.get("code"));
  const childId = String(formData.get("child_id") ?? "");
  if (!code || !childId) {
    redirect("/parent/classes?join=missing");
  }
  if (!isUuid(childId)) {
    redirect("/parent/classes?join=bad");
  }
  const db = sql();
  // P109: wrong class codes are counted per parent account and per IP.
  const joinKeys = [`classjoin:user:${userId}`, `classjoin:ip:${await clientIp()}`];
  const claim = await claimAttempts([{ key: joinKeys[0], max: 10, windowSeconds: 3600 }, { key: joinKeys[1], max: 30, windowSeconds: 3600 }]);
  if (claim.over) {
    redirect("/parent/classes?join=locked");
  }
  const classes = await db`
    SELECT id, name FROM classes WHERE code = ${code} LIMIT 1
  `;
  if (!classes[0]) {
    redirect("/parent/classes?join=bad");
  }
  await claim.release();
  const klass = classes[0] as { id: string; name: string };
  const kids = await db`
    SELECT id, display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${parent.household_id}::uuid
    LIMIT 1
  `;
  if (!kids[0]) {
    redirect("/parent/classes?join=bad");
  }
  const kid = kids[0] as { id: string; display_name: string };
  const added = await db`
    INSERT INTO enrollments (class_id, child_id)
    VALUES (${klass.id}::uuid, ${kid.id}::uuid)
    ON CONFLICT DO NOTHING
    RETURNING class_id
  `;
  await grantFreeAssignmentBooks(kid.id, klass.id);
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  revalidatePath("/parent/classes");
  // P202: the classes page looks the class and kid up from these ids (this family's kid, enrolled in that class).
  // P430: a kid who was already in the class is told so, instead of "Enrolled" (like P424 on Kid Home).
  redirect(`/parent/classes?join=${added[0] ? "ok" : "already"}&class=${klass.id}&kid=${kid.id}`);
}
