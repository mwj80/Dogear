import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { isAdmin } from "@/lib/admin";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { makePinResetCode } from "../actions";
import { ResetForm } from "./reset-form";

export const metadata = { title: "Kid sign-in help" };
export const dynamic = "force-dynamic";

function formatCreated(value: string | null) {
  if (!value) return "";
  return (
    new Date(value).toLocaleString("en-US", {
      timeZone: "America/New_York",
      month: "short",
      day: "numeric",
      year: "numeric"
    }) + " ET"
  );
}

/** P134: admin-only lookup of kid accounts by username or name (replaces the P131 claim-code page).
 *  Shows who the account is; never shows PINs or codes. */
export default async function AdminKidAccessPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (!(await isAdmin())) notFound();
  await ensureSchema();

  const params = await searchParams;
  const q = String(params.q ?? "").trim().slice(0, 40);

  type Hit = {
    id: string;
    display_name: string;
    username: string | null;
    in_family: boolean;
    age: number | null;
    created_at: string | null;
    locked: boolean;
  };
  let hits: Hit[] = [];
  let truncated = false;
  const tooShort = q.length > 0 && q.length < 2;
  if (q.length >= 2) {
    const needle = q.toLowerCase();
    const rows = (await sql()`
      SELECT id::text AS id, display_name, username, (household_id IS NOT NULL) AS in_family, age,
             created_at::text AS created_at, (locked_until IS NOT NULL AND locked_until > now()) AS locked
      FROM children
      WHERE position(${needle} in lower(display_name)) > 0
         OR position(${needle} in lower(coalesce(username, ''))) > 0
      ORDER BY (lower(coalesce(username, '')) = ${needle}) DESC, display_name
      LIMIT 21
    `) as Hit[];
    truncated = rows.length > 20;
    hits = rows.slice(0, 20);
  }

  return (
    <main className="narrow">
      <header className="top">
        <Link href="/admin">Back to admin</Link>
      </header>
      <h1>Kid sign-in help</h1>
      <p>
        Find a kid account by username or name. PINs are never shown. For a forgotten PIN, make a one-time
        reset code (shown once) after checking you are talking to the kid or their parent.
      </p>
      <div className="card">
        <form className="inline-form" action="/admin/kid-access" method="get">
          <label>
            Username or name
            <input name="q" defaultValue={q} maxLength={40} required minLength={2} autoComplete="off" placeholder="At least 2 letters" />
          </label>
          <button type="submit" className="btn">Search</button>
        </form>
        {tooShort && <p className="muted">Enter at least 2 letters.</p>}
      </div>
      {q.length >= 2 && (
        <div className="card">
          <h2>Results</h2>
          {hits.length === 0 ? (
            <p className="muted">No kid accounts match.</p>
          ) : (
            <>
              {truncated && <p className="muted">Showing the first 20. Try a more specific search.</p>}
              <ul className="reward-list">
                {hits.map((hit) => (
                  <li key={hit.id}>
                    <strong>{hit.display_name}</strong>
                    {hit.username ? ` · username ${hit.username}` : " · no username yet"}
                    {hit.in_family ? " · in a family" : " · no family"}
                    {hit.age != null ? ` · age ${hit.age}` : ""}
                    {hit.created_at ? ` · created ${formatCreated(hit.created_at)}` : ""}
                    {hit.locked ? " · locked (too many PIN tries)" : ""}
                    {hit.username ? (
                      <ResetForm childId={hit.id} action={makePinResetCode} />
                    ) : (
                      <p className="muted" style={{ margin: "0.35rem 0 0" }}>
                        No username yet: their parent can pick one and change the PIN on the parent Kids page.
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </main>
  );
}
