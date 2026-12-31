import Link from "next/link";
import { ParentHeader } from "@/app/parent/header";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { joinClassByCode } from "@/app/teacher/actions";
import { leaveClass } from "@/app/parent/leave-class";
import { SubmitButton } from "@/app/submit-button";
import { isUuid } from "@/lib/ids";

export const metadata = { title: "Classes" };

export default async function ClassesPage({
  searchParams
}: {
  searchParams: Promise<{ join?: string; class?: string; claim?: string; kid?: string; left?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const join = params.join;
  const claim = params.claim;

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  // P202: "Enrolled X in Y" / "Linked X" name the kid and class from ids (?kid=, ?class=), looked up only inside
  // this family (the kid must be enrolled in that class). No name text is taken from the URL.
  let claimedName = "";
  let joinedClass = "";
  try {
    if (isUuid(String(params.kid ?? ""))) {
      if (isUuid(String(params.class ?? ""))) {
        const rows = (await db`
          SELECT c.display_name, cl.name AS class_name
          FROM enrollments e JOIN children c ON c.id = e.child_id JOIN classes cl ON cl.id = e.class_id
          WHERE e.child_id = ${String(params.kid)}::uuid AND e.class_id = ${String(params.class)}::uuid
            AND c.household_id = ${household.household_id}::uuid
          LIMIT 1
        `) as { display_name: string; class_name: string }[];
        if (rows[0]) { claimedName = String(rows[0].display_name ?? ""); joinedClass = String(rows[0].class_name ?? ""); }
      } else {
        const rows = (await db`
          SELECT display_name FROM children WHERE id = ${String(params.kid)}::uuid AND household_id = ${household.household_id}::uuid LIMIT 1
        `) as { display_name: string }[];
        if (rows[0]) claimedName = String(rows[0].display_name ?? "");
      }
    }
  } catch {
    // generic wording below
  }

  const kids = (await db`
    SELECT id::text AS id, display_name
    FROM children
    WHERE household_id = ${household.household_id}::uuid
    ORDER BY created_at
  `) as { id: string; display_name: string }[];

  const enrollments = (await db`
    SELECT e.child_id::text AS child_id, cl.id::text AS class_id, cl.name AS class_name, cl.code
    FROM enrollments e
    JOIN classes cl ON cl.id = e.class_id
    WHERE e.child_id IN (SELECT id FROM children WHERE household_id = ${household.household_id}::uuid)
  `) as { child_id: string; class_id: string; class_name: string; code: string }[];

  const joinBanner =
    join === "ok"
      ? `Enrolled ${claimedName || "Kid"} in ${joinedClass || "the class"}.`
      : join === "already"
        ? `${claimedName || "Your kid"} is already in ${joinedClass || "that class"}.`
      : join === "bad"
        ? "That class code was not found."
        : join === "missing"
          ? "Enter a class code and pick a kid."
          : join === "locked"
            ? "Too many wrong class codes. Try again in an hour."
            : null;

  const claimBanner =
    claim === "ok"
      ? `Linked! ${claimedName || "Your teen"} now shows on your dashboard.`
      : claim === "bad"
        ? "That link code was not found, was already used, or has expired. Ask the teen to make a new one."
        : claim === "locked"
          ? "Too many tries, try again later."
          : claim === "missing"
            ? "Enter the link code."
            : claim === "full"
              ? "Your family already has the most kids allowed (10). Contact support at admin@litloot.net if you need more."
              : null;

  // P347: the answer after "Leave class". Only the kid's name (this family's own kid) is looked up from the id.
  const left = params.left;
  const leftBanner =
    left === "ok"
      ? "Removed " + (claimedName || "your kid") + " from the class. The class's books are off their shelf; their reading progress is kept."
      : left === "none"
        ? "That kid is not in that class (already removed)."
        : left === "bad"
          ? "Could not find that class or kid."
          : null;

  return (
    <main>
      <ParentHeader back />
      <h1>Classes</h1>
      <p>
        <Link href="/parent/kid/new">Kids</Link>
      </p>

      {joinBanner && (
        <div className="card" style={{ borderColor: join === "ok" || join === "already" ? "#2e7d32" : "#c62828" }}>
          <p className={join === "ok" || join === "already" ? "unlocked" : "overdue"} role={join === "ok" || join === "already" ? "status" : "alert"}>{joinBanner}</p>
        </div>
      )}
      {leftBanner && (
        <div className="card" style={{ borderColor: left === "ok" ? "#2e7d32" : "#c62828" }}>
          <p className={left === "ok" ? "unlocked" : "overdue"} role={left === "ok" ? "status" : "alert"}>{leftBanner}</p>
        </div>
      )}
      {claimBanner && (
        <div className="card" style={{ borderColor: claim === "ok" ? "#2e7d32" : "#c62828" }}>
          <p className={claim === "ok" ? "unlocked" : "overdue"} role={claim === "ok" ? "status" : "alert"}>{claimBanner}</p>
        </div>
      )}

      <div className="card">
        <h2>Current classes</h2>
        {kids.length === 0 ? (
          <p className="muted">No kids yet.</p>
        ) : (
          kids.map((kid) => {
            const kidClasses = enrollments.filter((e) => e.child_id === kid.id);
            return (
              <div key={kid.id} style={{ margin: "0.4rem 0" }}>
                <strong>{kid.display_name}</strong>
                {kidClasses.length === 0
                  ? <span className="muted"> — not in a class yet</span>
                  : <span> — {kidClasses.map((c) => c.class_name).join(", ")}</span>}
                {kidClasses.map((c) => (
                  <details key={c.class_id} style={{ margin: "0.25rem 0 0.25rem 1rem" }}>
                    <summary>Leave {c.class_name}</summary>
                    <form action={leaveClass} className="inline-form">
                      <input type="hidden" name="class_id" value={c.class_id} />
                      <input type="hidden" name="child_id" value={kid.id} />
                      <p className="muted">
                        {kid.display_name} will be taken out of this class and the teacher will no longer see their progress. The class&apos;s books leave their shelf (books your family owns stay). Reading progress is kept. To rejoin, you need the class code again.
                      </p>
                      <SubmitButton pendingLabel="Removing…">Yes, remove {kid.display_name}</SubmitButton>
                    </form>
                  </details>
                ))}
              </div>
            );
          })
        )}
      </div>

      <div className="card">
        <h2>Link a teen account</h2>
        <p className="muted">If a teen made their own account, ask them to tap &quot;Link to a parent&quot; on their page and give you the code. It works once and expires after 24 hours.</p>
        {/* P414: a plain form POST, so the browser loads the answer page in full and the Linked!/error banner always shows. */}
        <form action="/parent/classes/link" method="post" className="inline-form">
          <input name="link_code" placeholder="Link code" aria-label="Link code" required maxLength={12} autoComplete="off" style={{ textTransform: "uppercase" }} />
          <SubmitButton pendingLabel="Linking…">Link</SubmitButton>
        </form>
      </div>

      <div className="card">
        <h2>Join a class</h2>
        <p className="muted">Enter the code the teacher gave you to enroll one of your kids.</p>
        {kids.length === 0 ? (
          <p><Link href="/parent/kid/new">Add a kid first.</Link></p>
        ) : (
          <form action={joinClassByCode} className="stack">
            <label>
              Class code
              <input name="code" required maxLength={12} placeholder="ABC123" style={{ textTransform: "uppercase" }} />
            </label>
            <label>
              Kid
              <select name="child_id" required>
                {kids.map((kid) => (
                  <option key={kid.id} value={kid.id}>
                    {kid.display_name}
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" className="btn">
              Enroll
            </button>
          </form>
        )}
      </div>
    </main>
  );
}
