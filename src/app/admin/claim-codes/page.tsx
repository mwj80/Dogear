import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { isAdmin } from "@/lib/admin";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { ensureSchema } from "@/lib/ensure-schema";
import { revealClaimCode } from "../actions";

export const metadata = { title: "Find a teen's claim code" };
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

export default async function AdminClaimCodesPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string; shown?: string; error?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (!(await isAdmin())) notFound();
  await ensureSchema();

  const params = await searchParams;
  const q = String(params.q ?? "").trim().slice(0, 40);
  const shownId = isUuid(params.shown ?? "") ? String(params.shown) : "";
  const gone = params.error === "gone";

  const db = sql();
  let shownCode: string | null = null;
  if (shownId) {
    const recent = await db`
      SELECT 1
      FROM claim_code_reveals
      WHERE admin_clerk_user_id = ${userId}
        AND child_id = ${shownId}::uuid
        AND revealed_at > now() - interval '5 minutes'
      LIMIT 1
    `;
    if (recent[0]) {
      const row = await db`
        SELECT claim_code
        FROM children
        WHERE id = ${shownId}::uuid
          AND household_id IS NULL
          AND claim_code IS NOT NULL
        LIMIT 1
      `;
      shownCode = String((row[0] as { claim_code?: string } | undefined)?.claim_code ?? "") || null;
    }
  }

  type Hit = { id: string; display_name: string; age: number | null; created_at: string | null };
  let hits: Hit[] = [];
  let truncated = false;
  const tooShort = q.length > 0 && q.length < 2;
  if (q.length >= 2) {
    const needle = q.toLowerCase();
    const rows = (await db`
      SELECT id::text AS id, display_name, age, created_at::text AS created_at
      FROM children
      WHERE household_id IS NULL
        AND claim_code IS NOT NULL
        AND position(${needle} in lower(display_name)) > 0
      ORDER BY display_name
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
      <h1>Find a teen's claim code</h1>
      <p>
        Search unclaimed teen accounts (no family yet) by name. The claim code stays hidden until you
        click Show, and each reveal is logged. Share the code only with the teen or their parent.
      </p>
      {gone && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">That account is no longer unclaimed, or the code is gone.</p>
        </div>
      )}
      <div className="card">
        <form className="inline-form" action="/admin/claim-codes" method="get">
          <label>
            Name
            <input
              name="q"
              defaultValue={q}
              maxLength={40}
              required
              minLength={2}
              autoComplete="off"
              placeholder="At least 2 letters"
            />
          </label>
          <button type="submit" className="btn">Search</button>
        </form>
        {tooShort && <p className="muted">Enter at least 2 letters of the teen's name.</p>}
      </div>
      {q.length >= 2 && (
        <div className="card">
          <h2>Results</h2>
          {hits.length === 0 ? (
            <p className="muted">No unclaimed teens match that name.</p>
          ) : (
            <>
              {truncated && <p className="muted">Showing the first 20. Try a more specific name.</p>}
              <ul className="reward-list">
                {hits.map((hit) => {
                  const revealed = shownId === hit.id && shownCode;
                  return (
                    <li key={hit.id}>
                      <strong>{hit.display_name}</strong>
                      {hit.age != null ? ` · age ${hit.age}` : ""}
                      {hit.created_at ? ` · created ${formatCreated(hit.created_at)}` : ""}
                      {revealed ? (
                        <p style={{ margin: "0.4rem 0 0", fontWeight: 600 }}>
                          Claim code: <span style={{ letterSpacing: "0.12em" }}>{shownCode}</span>
                          <span className="muted" style={{ fontWeight: 400 }}>
                            {" "}
                            (visible here for 5 minutes)
                          </span>
                        </p>
                      ) : (
                        <form action={revealClaimCode} style={{ marginTop: "0.35rem" }}>
                          <input type="hidden" name="child_id" value={hit.id} />
                          <input type="hidden" name="q" value={q} />
                          <button type="submit" className="btn btn-sm">Show claim code</button>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
    </main>
  );
}
