export const metadata = { title: "Edit assignment" };

import { notFound } from "next/navigation";
import { TeacherHeader } from "../../../header";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { requireTeacher } from "@/lib/teacher-access";
import { EditForm } from "./form";
import { TeacherGutenbergSearch } from "../../../gutenberg-search";
import { searchNewGutenbergBooks } from "@/lib/gutenberg-import";
import { shownError } from "@/lib/form-error";
import { clip, oneLine } from "@/lib/form-text";

export default async function EditAssignmentPage({
  params,
  searchParams
}: {
  params: Promise<{ assignmentId: string }>;
  searchParams: Promise<{ error?: string; es?: string; saved?: string; q?: string }>;
}) {
  const query = await searchParams;
  const formError = shownError(query.error, query.es);
  const saved = query.saved === "1";
  const q = clip(oneLine(query.q), 100); // P401: never cut an emoji in half
  const { assignmentId } = await params;
  if (!isUuid(assignmentId)) notFound();
  const teacher = await requireTeacher();
  const db = sql();

  const rows = await db`
    SELECT a.id::text AS id, a.title, a.criteria_type,
           (a.criteria_json->>'pages')::int AS pages,
           a.book_id::text AS book_id, a.due_date::text AS due_date,
           cl.name AS class_name
    FROM assignments a
    JOIN classes cl ON cl.id = a.class_id
    WHERE a.id = ${assignmentId}::uuid
      AND cl.teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!rows[0]) notFound();
  const assignment = rows[0] as {
    id: string;
    title: string;
    criteria_type: string;
    pages: number | null;
    book_id: string;
    due_date: string | null;
    class_name: string;
  };

  // Imported books show to a teacher only when a kid in one of their classes (or their own
  // household) holds the book, or one of their classes already has it assigned.
  const books = (await db`
    SELECT id, slug, title, author FROM books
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
    slug: string;
    title: string;
    author: string;
  }[];

  // Project Gutenberg results: the same search as the shop, minus the books this teacher can already see.
  const catalog = q ? await searchNewGutenbergBooks(q, books) : { hits: [], error: "" };
  const started = await db`
    SELECT 1
    FROM progress p
    JOIN enrollments e ON e.child_id = p.child_id
    JOIN assignments a ON a.class_id = e.class_id AND a.book_id = p.book_id
    WHERE a.id = ${assignmentId}::uuid
      AND p.max_location > 0
    LIMIT 1
  `;
  const hasProgress = Boolean(started[0]);

  return (
    <main>
      <TeacherHeader dual={teacher.dual} back />
      {saved && !formError && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Assignment saved.</p>
        </div>
      )}
      {formError && !saved && <div className="warning" role="alert">{formError}</div>}
      <h1>Edit assignment</h1>
      <p className="muted">{assignment.class_name} · {assignment.title}</p>

      <TeacherGutenbergSearch
        q={q}
        hitCount={catalog.hits.length}
        error={catalog.error}
        clearHref={`/teacher/assignment/${assignment.id}/edit`}
      />

      <div className="card">
        <h2>Details</h2>
        <EditForm
          assignment={assignment}
          books={books.map((book) => ({ id: book.id, title: book.title }))}
          gutenbergHits={catalog.hits.map((hit) => ({ gutenbergId: hit.gutenbergId, title: hit.title, author: hit.author }))}
          hasProgress={hasProgress}
        />
      </div>
    </main>
  );
}
