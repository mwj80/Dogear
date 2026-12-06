import Link from "next/link";
import { notFound } from "next/navigation";
import { TeacherHeader } from "../../../header";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { requireTeacher } from "@/lib/teacher-access";
import { AssignForm } from "./form";

export default async function AssignPage({
  params,
  searchParams
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const formError = String((await searchParams).error ?? "").trim();
  const { classId } = await params;
  if (!isUuid(classId)) notFound();
  const teacher = await requireTeacher();
  const db = sql();

  const classes = await db`
    SELECT id, name
    FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!classes[0]) notFound();
  const klass = classes[0] as { id: string; name: string };

  // Imported books show to a teacher only when a kid in one of their classes (or their own
  // household) holds the book, or one of their classes already has it assigned.
  const books = (await db`
    SELECT id, title FROM books
    WHERE books.slug NOT LIKE 'gutenberg-%'
       OR EXISTS (
         SELECT 1 FROM kid_books kb
         JOIN enrollments e ON e.child_id = kb.child_id
         JOIN classes cl ON cl.id = e.class_id
         WHERE kb.book_id = books.id AND cl.teacher_user_id = ${teacher.user_id}::uuid)
       OR EXISTS (
         SELECT 1 FROM assignments a JOIN classes cl ON cl.id = a.class_id
         WHERE a.book_id = books.id AND cl.teacher_user_id = ${teacher.user_id}::uuid)
       OR EXISTS (
         SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
         WHERE kb.book_id = books.id AND c.household_id = ${teacher.household_id ?? null}::uuid)
    ORDER BY title
  `) as {
    id: string;
    title: string;
  }[];

  return (
    <main>
      <TeacherHeader dual={teacher.dual} />
      {formError && <div className="warning">{formError}</div>}
      <h1>Assign to {klass.name}</h1>

      <div className="card">
        <AssignForm classId={klass.id} books={books} />
      </div>
    </main>
  );
}
