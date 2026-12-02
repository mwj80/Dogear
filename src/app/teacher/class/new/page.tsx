import Link from "next/link";
import { sql } from "@/lib/db";
import { requireTeacher } from "@/lib/teacher-access";
import { createClass } from "../../actions";
import { SubmitButton } from "../../../submit-button";

export default async function NewClassPage() {
  const teacher = await requireTeacher();
  const rows = await sql()`SELECT name FROM classes WHERE teacher_user_id = ${teacher.user_id}::uuid`;
  const names = rows.map((row) => String((row as { name: string }).name));

  return (
    <main>
      <header className="top">
        <Link href="/teacher">Back to teacher</Link>
      </header>
      <h1>New class</h1>

      <div className="card">
        <form action={createClass} className="stack">
          <label>
            Name
            <input name="name" required maxLength={40} placeholder="Reading group" />
          </label>
          {names.length > 0 && (
            <p className="muted">You already have: {names.join(", ")}. A matching name still works.</p>
          )}
          <SubmitButton>Create class</SubmitButton>
        </form>
      </div>
    </main>
  );
}
