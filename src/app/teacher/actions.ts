"use server";

import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { fail } from "@/lib/form-error";
import { revalidatePath } from "next/cache";
import { sql } from "@/lib/db";
import { ensureUser } from "@/lib/ensure-user";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { newClassCode } from "@/lib/class-code";

async function teacherOfUser() {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  const u = await ensureUser({ clerkUserId: userId, email, verified });
  const db = sql();
  const hh = await db`
    SELECT id FROM households WHERE parent_user_id = ${u.id}::uuid LIMIT 1
  `;
  return { user_id: u.id, household_id: hh[0]?.id as string | undefined };
}

function dueDate(formData: FormData) {
  const value = String(formData.get("due_date") ?? "").trim();
  return value || null;
}

export async function createClass(formData: FormData) {
  const teacher = await teacherOfUser();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) fail("/teacher", "Class name is required");
  await ensureSchema();
  const db = sql();
  await db`UPDATE users SET is_teacher = true WHERE id = ${teacher.user_id}::uuid`;
  const code = newClassCode();
  await db`
    INSERT INTO classes (teacher_user_id, name, code)
    VALUES (${teacher.user_id}::uuid, ${name}, ${code})
  `;
  revalidatePath("/teacher");
}

export async function renameClass(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!classId || !name) fail("/teacher", "Class and name are required");
  const db = sql();
  await db`
    UPDATE classes
    SET name = ${name}
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
  `;
  revalidatePath("/teacher");
  revalidatePath("/parent");
}

export async function removeClass(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  if (!classId) fail("/teacher", "Missing class");
  const db = sql();
  await db`
    DELETE FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
  `;
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  redirect("/teacher");
}

export async function enrollKid(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const childId = String(formData.get("child_id") ?? "");
  if (!classId || !childId) fail(classId ? `/teacher/class/${classId}/add` : "/teacher", "Class and kid are required");
  const db = sql();
  const owned = await db`
    SELECT id FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!owned[0]) throw new Error("Class not found");
  const kid = await db`
    SELECT id FROM children
    WHERE id = ${childId}::uuid AND household_id = ${teacher.household_id}::uuid
    LIMIT 1
  `;
  if (!kid[0]) throw new Error("Kid not in this household");
  await db`
    INSERT INTO enrollments (class_id, child_id)
    VALUES (${classId}::uuid, ${childId}::uuid)
    ON CONFLICT DO NOTHING
  `;
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
}

export async function removeEnrollment(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const childId = String(formData.get("child_id") ?? "");
  if (!classId || !childId) fail(classId ? `/teacher/class/${classId}/add` : "/teacher", "Class and kid are required");
  const db = sql();
  await db`
    DELETE FROM enrollments e
    USING classes cl
    WHERE e.class_id = ${classId}::uuid
      AND e.child_id = ${childId}::uuid
      AND e.class_id = cl.id
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
  `;
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
}

export async function createAssignment(formData: FormData) {
  const teacher = await teacherOfUser();
  const classId = String(formData.get("class_id") ?? "");
  const bookId = String(formData.get("book_id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const goal = String(formData.get("goal") ?? "finish");
  const pages = Number(formData.get("pages") ?? 0);
  const due = dueDate(formData);
  if (!classId || !bookId || !title) fail(classId ? `/teacher/class/${classId}/assign` : "/teacher", "Class, book, and title are required");
  if (goal === "pages" && (!pages || pages < 1)) fail(classId ? `/teacher/class/${classId}/assign` : "/teacher", "Enter a page count");
  const db = sql();
  const owned = await db`
    SELECT id FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!owned[0]) throw new Error("Class not found");
  const type = goal === "pages" ? "total_pages" : "finish_book";
  const criteria = goal === "pages" ? JSON.stringify({ pages }) : "{}";
  await db`
    INSERT INTO assignments (class_id, title, book_id, criteria_type, criteria_json, due_date)
    VALUES (
      ${classId}::uuid,
      ${title},
      ${bookId}::uuid,
      ${type},
      ${criteria}::jsonb,
      ${due}::date
    )
  `;

  // Grant free non-DRM books to enrolled kids who don't have them
  const bookRows = await db`
    SELECT price_cents, COALESCE(drm_required, false) AS drm_required
    FROM books WHERE id = ${bookId}::uuid LIMIT 1
  `;
  const book = bookRows[0] as { price_cents: number; drm_required: boolean } | undefined;
  if (book && book.price_cents === 0 && !book.drm_required) {
    const kids = await db`
      SELECT child_id FROM enrollments WHERE class_id = ${classId}::uuid
    `;
    for (const k of kids as { child_id: string }[]) {
      await db`
        INSERT INTO kid_books (child_id, book_id, purchased_by)
        VALUES (${k.child_id}::uuid, ${bookId}::uuid, 'self')
        ON CONFLICT DO NOTHING
      `;
    }
  }

  revalidatePath("/teacher");
  revalidatePath("/kid");
  return title;
}

export async function updateAssignment(formData: FormData) {
  const teacher = await teacherOfUser();
  const assignmentId = String(formData.get("assignment_id") ?? "");
  const bookId = String(formData.get("book_id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const goal = String(formData.get("goal") ?? "finish");
  const pages = Number(formData.get("pages") ?? 0);
  const due = dueDate(formData);
  if (!assignmentId || !bookId || !title) fail(assignmentId ? `/teacher/assignment/${assignmentId}/edit` : "/teacher", "Assignment, book, and title are required");
  if (goal === "pages" && (!pages || pages < 1)) fail(assignmentId ? `/teacher/assignment/${assignmentId}/edit` : "/teacher", "Enter a page count");
  const db = sql();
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
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
}

export async function removeAssignment(formData: FormData) {
  const teacher = await teacherOfUser();
  const assignmentId = String(formData.get("assignment_id") ?? "");
  if (!assignmentId) throw new Error("Missing assignment");
  const db = sql();
  await db`
    DELETE FROM assignments a
    USING classes cl
    WHERE a.id = ${assignmentId}::uuid
      AND a.class_id = cl.id
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
  `;
  revalidatePath("/teacher");
  revalidatePath("/kid");
  redirect("/teacher");
}

/** Parent enters a class code to enroll one of their kids. */
export async function joinClassByCode(formData: FormData) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const parent = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();
  const code = String(formData.get("code") ?? "").trim().toUpperCase();
  const childId = String(formData.get("child_id") ?? "");
  if (!code || !childId) {
    redirect("/parent/kid/new?join=missing");
  }
  const db = sql();
  const classes = await db`
    SELECT id, name FROM classes WHERE code = ${code} LIMIT 1
  `;
  if (!classes[0]) {
    redirect("/parent/kid/new?join=bad");
  }
  const klass = classes[0] as { id: string; name: string };
  const kids = await db`
    SELECT id, display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${parent.household_id}::uuid
    LIMIT 1
  `;
  if (!kids[0]) {
    redirect("/parent/kid/new?join=bad");
  }
  const kid = kids[0] as { id: string; display_name: string };
  await db`
    INSERT INTO enrollments (class_id, child_id)
    VALUES (${klass.id}::uuid, ${kid.id}::uuid)
    ON CONFLICT DO NOTHING
  `;
  revalidatePath("/teacher");
  revalidatePath("/parent");
  revalidatePath("/kid");
  redirect(`/parent/kid/new?join=ok&class=${encodeURIComponent(klass.name)}&name=${encodeURIComponent(kid.display_name)}`);
}
