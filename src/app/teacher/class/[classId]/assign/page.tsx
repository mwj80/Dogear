import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth, currentUser } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { AssignForm } from "./form";

export default async function AssignPage({
  params,
  searchParams
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const formError = String((await searchParams).error ?? "").trim();
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { classId } = await params;
  if (!isUuid(classId)) notFound();
  const { email, verified } = await clerkIdentity();
  const teacher = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();

  const classes = await db`
    SELECT id, name
    FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!classes[0]) notFound();
  const klass = classes[0] as { id: string; name: string };

  const books = (await db`SELECT id, title FROM books ORDER BY title`) as {
    id: string;
    title: string;
  }[];

  return (
    <main>
      <header className="top">
        <Link href="/teacher">Back to teacher</Link>
      </header>
      {formError && <div className="warning">{formError}</div>}
      <h1>Assign to {klass.name}</h1>

      <div className="card">
        <AssignForm classId={klass.id} books={books} />
      </div>
    </main>
  );
}
