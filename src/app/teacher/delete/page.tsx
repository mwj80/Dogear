import Link from "next/link";
import { sql } from "@/lib/db";
import { requireTeacher } from "@/lib/teacher-access";
import { TeacherHeader } from "../header";
import { deleteTeacherAccount } from "./actions";
import { DeleteForm } from "@/app/delete-form";

export const metadata = { title: "Delete account" };

export default async function TeacherDeletePage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const error = String(params.error ?? "");
  const teacher = await requireTeacher();
  const isParent = Boolean(teacher.dual || teacher.household_id);
  const db = sql();
  const counts = (await db`
    SELECT
      (SELECT count(*)::int FROM classes WHERE teacher_user_id = ${teacher.user_id}::uuid) AS classes,
      (SELECT count(DISTINCT e.child_id)::int FROM enrollments e JOIN classes c ON c.id = e.class_id
        WHERE c.teacher_user_id = ${teacher.user_id}::uuid) AS students,
      (SELECT count(*)::int FROM assignments a JOIN classes c ON c.id = a.class_id
        WHERE c.teacher_user_id = ${teacher.user_id}::uuid) AS assignments
  `)[0] as { classes: number; students: number; assignments: number };

  return (
    <main style={{ maxWidth: 480, margin: "2rem auto", padding: "0 1rem" }}>
      <TeacherHeader dual={teacher.dual} back />
      <h1>Delete account</h1>
      <p>
        Deleting permanently removes your teacher account: your {counts.classes} class{counts.classes === 1 ? "" : "es"} and join codes, your {counts.assignments} assignment{counts.assignments === 1 ? "" : "s"}, and your sign-in. It cannot be undone.
      </p>
      <p>
        {/* P421: "Your 1 student are not deleted" read wrong; one student now reads "is" and "their family". */}
        {counts.students === 1 ? (
          <>Your 1 student is not deleted. They and their family keep their account, reading progress, balance and rewards. They just leave your classes, and books you assigned that their family does not own leave their shelf (their reading progress is kept).</>
        ) : (
          <>Your {counts.students} students are not deleted. They and their families keep their accounts, reading progress, balances and rewards. They just leave your classes, and books you assigned that their family does not own leave their shelf (their reading progress is kept).</>
        )}
      </p>
      {isParent && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-delete-teacher-parent="">
          <p className="overdue" role="alert">
            This account is also a parent account, so it can&apos;t be deleted here. Open Delete account in the parent Settings instead; that also removes your classes. Questions: admin@litloot.net.
          </p>
          <p><Link href="/parent/delete">Go to parent Delete account</Link></p>
        </div>
      )}
      {error === "confirm" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">Type DELETE exactly to confirm.</p>
        </div>
      )}
      {error === "parent" && !isParent && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">This account can&apos;t be deleted here. Nothing was deleted. Contact admin@litloot.net.</p>
        </div>
      )}
      <DeleteForm action={deleteTeacherAccount} blocked={isParent} pendingLabel="Deleting…" />
    </main>
  );
}
