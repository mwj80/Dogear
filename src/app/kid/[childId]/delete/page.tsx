import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { assertKidAccess } from "@/lib/kid-auth";
import { isUuid } from "@/lib/ids";
import { deleteTeenAccount } from "./actions";

export const metadata = { title: "Delete account" };

export default async function KidDeletePage({
  params,
  searchParams
}: {
  params: Promise<{ childId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { childId } = await params;
  await assertKidAccess(childId);
  if (!isUuid(childId)) notFound();
  const paramsQuery = await searchParams;
  const error = String(paramsQuery.error ?? "");

  const rows = await sql()`
    SELECT display_name, household_id
    FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  const kid = rows[0] as { display_name?: string; household_id: string | null } | undefined;
  if (!kid || kid.household_id) notFound();

  return (
    <main style={{ maxWidth: 480, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href={`/kid/${childId}`}>Back</Link>
      </header>
      <h1>Delete my account</h1>
      <p>
        This permanently deletes this reading account, books, and progress. It cannot be undone.
      </p>
      {error === "confirm" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">Type DELETE exactly to confirm.</p>
        </div>
      )}
      <form action={deleteTeenAccount}>
        <input type="hidden" name="child_id" value={childId} />
        <label>
          Type DELETE to confirm
          <input name="confirm" autoComplete="off" required />
        </label>
        <button type="submit" className="btn" style={{ background: "#c62828" }}>
          Delete my account
        </button>
      </form>
    </main>
  );
}
