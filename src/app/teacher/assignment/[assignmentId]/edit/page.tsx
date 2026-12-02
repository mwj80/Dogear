import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth, currentUser } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { EditForm } from "./form";

export default async function EditAssignmentPage({
  params,
  searchParams
}: {
  params: Promise<{ assignmentId: string }>;
  searchParams: Promise<{ error?: string; saved?: string }>;
}) {
  const query = await searchParams;
  const formError = String(query.error ?? "").trim();
  const saved = query.saved === "1";
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { assignmentId } = await params;
  if (!isUuid(assignmentId)) notFound();
  const { email, verified } = await clerkIdentity();
  const teacher = await ensureHousehold({ clerkUserId: userId, email, verified });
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

  const books = (await db`SELECT id, title FROM books ORDER BY title`) as {
    id: string;
    title: string;
  }[];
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
      <header className="top">
        <Link href="/teacher">Back to teacher</Link>
      </header>
      {saved && !formError && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked">Assignment saved.</p>
        </div>
      )}
      {formError && !saved && <div className="warning">{formError}</div>}
      <h1 style={{ fontStyle: "italic", textDecoration: "underline" }}>Edit assignment</h1>
      <p className="muted">{assignment.class_name} · {assignment.title}</p>

      <div className="card">
        <h2 style={{ textDecoration: "underline" }}>Details</h2>
        <EditForm assignment={assignment} books={books} hasProgress={hasProgress} />
      </div>
    </main>
  );
}
