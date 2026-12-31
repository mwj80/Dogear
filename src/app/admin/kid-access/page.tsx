import { auth } from "@clerk/nextjs/server";
import { isAdmin } from "@/lib/admin";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureSchema } from "@/lib/ensure-schema";
import { changeUsernameAsAdmin, makePinResetCode, releaseHoldAsAdmin } from "../actions";
import { ResetForm } from "./reset-form";
import { USERNAME_CHANGE_MESSAGES, type UsernameChangeError } from "@/lib/username";
import { clip, oneLine } from "@/lib/form-text";
import { BackLink } from "@/app/back-link";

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
  searchParams: Promise<{ q?: string; error?: string; done?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (!(await isAdmin())) notFound();
  await ensureSchema();

  const params = await searchParams;
  const q = clip(oneLine(params.q), 40);
  const flash =
    params.done === "changed"
      ? "Username changed. The old name is held for 30 days unless you release it."
      : params.done === "released"
        ? "That username is no longer held. Someone else may now pick it."
        : params.error && (params.error in USERNAME_CHANGE_MESSAGES || params.error === "holdgone")
          ? params.error === "holdgone"
            ? "That hold is no longer active."
            : USERNAME_CHANGE_MESSAGES[params.error as UsernameChangeError]
          : null;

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

  type Hold = { id: string; username: string; child_id: string; display_name: string; held_until: string };
  let holds: Hold[] = [];
  if (q.length >= 2) {
    const needle = q.toLowerCase();
    holds = (await sql()`
      SELECT h.id::text AS id, h.username, h.child_id::text AS child_id, c.display_name,
             h.held_until::text AS held_until
      FROM username_holds h
      JOIN children c ON c.id = h.child_id
      WHERE h.held_until > now()
        AND (position(${needle} in h.username) > 0 OR position(${needle} in lower(c.display_name)) > 0)
      ORDER BY h.held_until
      LIMIT 20
    `) as Hold[];
  }

  return (
    <main className="narrow">
      <header className="top">
        <BackLink href="/admin" place="admin" />
      </header>
      <h1>Kid sign-in help</h1>
      <p>
        Find a kid account by username or name. PINs are never shown. For a forgotten PIN, make a one-time
        reset code (shown once) after checking you are talking to the kid or their parent. You can also
        change a username (this does not count toward the 3-per-30-days limit) or release a held name early;
        both need a short reason and are logged.
      </p>
      {flash && (
        <div className="card" style={{ borderColor: params.done ? "#2e7d32" : "#d32f2f" }}>
          <p className={params.done ? "unlocked" : "overdue"}>{flash}</p>
        </div>
      )}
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
                      <>
                        <ResetForm childId={hit.id} action={makePinResetCode} />
                        <form action={changeUsernameAsAdmin} className="stack" style={{ marginTop: "0.6rem" }}>
                          <input type="hidden" name="child_id" value={hit.id} />
                          <input type="hidden" name="q" value={q} />
                          <label>
                            New username
                            <input name="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" autoComplete="off" autoCapitalize="none" />
                          </label>
                          <label>
                            Reason
                            <input name="reason" required minLength={3} maxLength={200} autoComplete="off" placeholder="Why this change" />
                          </label>
                          <button type="submit" className="btn btn-sm">Change username</button>
                        </form>
                      </>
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
      {q.length >= 2 && (
        <div className="card">
          <h2>Held usernames</h2>
          {holds.length === 0 ? (
            <p className="muted">No held usernames match this search.</p>
          ) : (
            <ul className="reward-list">
              {holds.map((h) => (
                <li key={h.id}>
                  <strong>{h.username}</strong>
                  {` · held from ${h.display_name} until ${formatCreated(h.held_until)}`}
                  <form action={releaseHoldAsAdmin} className="stack" style={{ marginTop: "0.4rem" }}>
                    <input type="hidden" name="hold_id" value={h.id} />
                    <input type="hidden" name="q" value={q} />
                    <label>
                      Reason
                      <input name="reason" required minLength={3} maxLength={200} autoComplete="off" placeholder="Why release this name" />
                    </label>
                    <button type="submit" className="btn btn-sm">Release hold</button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </main>
  );
}

