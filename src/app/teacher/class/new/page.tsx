import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureUser } from "@/lib/ensure-user";
import { createClass } from "../../actions";
import { SubmitButton } from "../../../submit-button";

export default async function NewClassPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  const u = await ensureUser({ clerkUserId: userId, email, verified });
  const rows = await sql()`SELECT name FROM classes WHERE teacher_user_id = ${u.id}::uuid`;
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
