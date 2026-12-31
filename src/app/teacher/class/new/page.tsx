export const metadata = { title: "New class" };

import { sql } from "@/lib/db";
import { TeacherHeader } from "../../header";
import { requireTeacher } from "@/lib/teacher-access";
import { createClass } from "../../actions";
import { SubmitButton } from "../../../submit-button";
import { shownError } from "@/lib/form-error";

export default async function NewClassPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; es?: string }>;
}) {
  // P428: createClass sends its errors back here (blank name, the 50-class limit, join code failure), but this page
  // never showed them, so the form just came back with no word. Shown like the class page does.
  const errorParams = await searchParams;
  const formError = shownError(errorParams.error, errorParams.es);
  const teacher = await requireTeacher();
  const rows = await sql()`SELECT name FROM classes WHERE teacher_user_id = ${teacher.user_id}::uuid`;
  const names = rows.map((row) => String((row as { name: string }).name));

  return (
    <main>
      <TeacherHeader dual={teacher.dual} back />
      <h1>New class</h1>
      {formError && <div className="warning" role="alert">{formError}</div>}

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
