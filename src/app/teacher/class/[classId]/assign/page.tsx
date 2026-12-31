import { TabTitle } from "../../../../tab-title";
import { notFound } from "next/navigation";
import { TeacherHeader } from "../../../header";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { requireTeacher } from "@/lib/teacher-access";
import { AssignForm } from "./form";
import { TeacherGutenbergSearch } from "../../../gutenberg-search";
import { searchNewGutenbergBooks } from "@/lib/gutenberg-import";
import { shownError } from "@/lib/form-error";
import { clip, oneLine } from "@/lib/form-text";

export default async function AssignPage({
  params,
  searchParams
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<{ error?: string; es?: string; q?: string }>;
}) {
  const query = await searchParams;
  const formError = shownError(query.error, query.es);
  const q = clip(oneLine(query.q), 100); // P401: never cut an emoji in half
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

  return (
    <main>
      <TeacherHeader dual={teacher.dual} back />
      {formError && <div className="warning" role="alert">{formError}</div>}
      <TabTitle title={`Assign to ${klass.name}`} />
      <h1>Assign to {klass.name}</h1>
      <p className="muted">Once kids from 3 or more families join, assigned books are free for the students in this class while the assignment is open.</p>

      <TeacherGutenbergSearch
        q={q}
        hitCount={catalog.hits.length}
        error={catalog.error}
        clearHref={`/teacher/class/${klass.id}/assign`}
      />

      <div className="card">
        <AssignForm
          classId={klass.id}
          books={books.map((book) => ({ id: book.id, title: book.title }))}
          gutenbergHits={catalog.hits.map((hit) => ({ gutenbergId: hit.gutenbergId, title: hit.title, author: hit.author }))}
        />
      </div>
    </main>
  );
}
