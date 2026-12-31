export const metadata = { title: "Class administration" };

import { notFound } from "next/navigation";
import { TeacherHeader } from "../../../header";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { requireTeacher } from "@/lib/teacher-access";
import { ensureSchema } from "@/lib/ensure-schema";
import { enrollKid, removeClass, removeEnrollment, renameClass, createJoinCode } from "../../../actions";
import { ConfirmButton } from "../../../confirm-button";
import { SubmitButton } from "@/app/submit-button";
import { shownError } from "@/lib/form-error";

export default async function ClassAdminPage({
  params,
  searchParams
}: {
  params: Promise<{ classId: string }>;
  searchParams: Promise<{ error?: string; es?: string; joincode?: string; renamed?: string; added?: string; removed?: string; already?: string }>;
}) {
  const errorParams = await searchParams;
  const formError = shownError(errorParams.error, errorParams.es);
  const { classId } = await params;
  if (!isUuid(classId)) notFound();
  const teacher = await requireTeacher();
  const db = sql();
  await ensureSchema();

  const classes = await db`
    SELECT id, name, code
    FROM classes
    WHERE id = ${classId}::uuid AND teacher_user_id = ${teacher.user_id}::uuid
    LIMIT 1
  `;
  if (!classes[0]) notFound();
  const klass = classes[0] as { id: string; name: string; code: string | null };

  // P454 (Matt, Dec 14): confirmations after renaming the class, or adding / removing a kid. The kid is named from
  // its id (?added= / ?removed=), looked up by that id (a removed kid may be from another family and no longer enrolled).
  // P474 (Matt, Dec 14): only name a kid who is enrolled in this class right now. Any other id in the link gets the
  // generic message with no name, so a changed link can't show another kid's name.
  const kidNameFor = async (id: unknown) => {
    if (!isUuid(String(id ?? ""))) return null;
    const rows = (await db`
      SELECT c.display_name FROM children c
      JOIN enrollments e ON e.child_id = c.id AND e.class_id = ${klass.id}::uuid
      WHERE c.id = ${String(id)}::uuid
      LIMIT 1
    `) as { display_name: string }[];
    return rows[0] ? String(rows[0].display_name ?? "").trim() || null : null;
  };
  const addedKid = !formError && errorParams.added ? await kidNameFor(errorParams.added) : null;
  // P474: a removed kid is no longer enrolled, and nothing records the removal, so the removal message never names the kid.
  const removedShown = !formError && isUuid(String(errorParams.removed ?? ""));
  const alreadyKid = !formError && errorParams.already ? await kidNameFor(errorParams.already) : null;

  const enrolled = (await db`
    SELECT c.id::text AS child_id, c.display_name
    FROM enrollments e
    JOIN children c ON c.id = e.child_id
    WHERE e.class_id = ${klass.id}::uuid
    ORDER BY c.display_name
  `) as { child_id: string; display_name: string }[];
  const enrolledIds = new Set(enrolled.map((e) => e.child_id));

  const kids = teacher.household_id
    ? ((await db`
        SELECT id, display_name
        FROM children
        WHERE household_id = ${teacher.household_id}::uuid
        ORDER BY display_name
      `) as { id: string; display_name: string }[])
    : [];
  const available = kids.filter((kid) => !enrolledIds.has(kid.id));

  return (
    <main>
      <TeacherHeader dual={teacher.dual} back />
      {formError && <div className="warning" role="alert">{formError}</div>}
      {/* P257: confirmation after "New join code" / "Create join code" (the code itself is only shown below). */}
      {!formError && klass.code && errorParams.joincode === "new" && (
        <p className="unlocked" role="status">New join code is ready. The old code no longer works.</p>
      )}
      {!formError && klass.code && errorParams.joincode === "made" && (
        <p className="unlocked" role="status">Join code is ready.</p>
      )}
      {!formError && errorParams.renamed === "1" && (
        <p className="unlocked" role="status">Class renamed.</p>
      )}
      {!formError && errorParams.added && (
        <p className="unlocked" role="status">{addedKid ? <>Added {addedKid} to the class.</> : <>Kid added to the class.</>}</p>
      )}
      {removedShown && (
        <p className="unlocked" role="status">Kid removed from the class.</p>
      )}
      {!formError && errorParams.already && (
        <p className="unlocked" role="status">{alreadyKid ? <>{alreadyKid} is already in the class.</> : <>Already in the class.</>}</p>
      )}
      <h1>Class administration</h1>
      <p className="muted">{klass.name}</p>

      <div className="card">
        <h2>Class code</h2>
        <p>Give this code to your students. Kids enter it on their own page to join the class. A parent can also enter it on their Classes page.</p>
        {klass.code ? (
          <>
            <p style={{ fontSize: "1.4rem", fontWeight: 700, letterSpacing: "0.15em", margin: "0.25rem 0" }}>
              {klass.code}
            </p>
            {/* P244: replace a code that was shared too widely. */}
            <form action={createJoinCode}>
              <input type="hidden" name="class_id" value={klass.id} />
              <p className="muted">If this code was shared with the wrong people, make a new one. The old code stops working right away. Students already in the class stay in it.</p>
              <SubmitButton className="btn secondary">New join code</SubmitButton>
            </form>
          </>
        ) : (
          <form action={createJoinCode}>
            <input type="hidden" name="class_id" value={klass.id} />
            <button type="submit" className="btn">Create join code</button>
          </form>
        )}
      </div>

      <div className="card">
        <h2>Rename</h2>
        <form action={renameClass} className="inline-form">
          <input type="hidden" name="class_id" value={klass.id} />
          <label>
            Name
            <input name="name" required maxLength={40} defaultValue={klass.name} style={{ width: "100%", maxWidth: "none" }} />
          </label>
          <button type="submit" className="btn">
            Rename
          </button>
        </form>
      </div>

      <div className="card">
        <h2>Kids</h2>
        {enrolled.length === 0 ? (
          <p>No kids enrolled.</p>
        ) : (
          enrolled.map((kid) => (
            <form key={kid.child_id} action={removeEnrollment} className="inline-form">
              <input type="hidden" name="class_id" value={klass.id} />
              <input type="hidden" name="child_id" value={kid.child_id} />
              <span>{kid.display_name}</span>
              <ConfirmButton message={`Remove ${kid.display_name} from this class? Their reading progress is kept.`} className="btn secondary">
                Remove
              </ConfirmButton>
            </form>
          ))
        )}
      </div>

      {teacher.household_id && kids.length > 0 ? (
        <div className="card">
          <h2>Add kid from this household</h2>
          {available.length === 0 ? (
            <p>No kids available to add. Every kid in the household is already enrolled.</p>
          ) : (
            <form action={enrollKid} className="stack">
              <input type="hidden" name="class_id" value={klass.id} />
              <label>
                Kid
                <select name="child_id" required>
                  {available.map((kid) => (
                    <option key={kid.id} value={kid.id}>
                      {kid.display_name}
                    </option>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn">
                Add
              </button>
            </form>
          )}
        </div>
      ) : null}

      <div className="card">
        <h2>Remove class</h2>
        <form action={removeClass}>
          <input type="hidden" name="class_id" value={klass.id} />
          <ConfirmButton message={`Remove ${klass.name}? Assignments and the roster will be deleted. Kids' reading progress is kept.`} className="btn secondary">
            Remove class
          </ConfirmButton>
        </form>
      </div>
    </main>
  );
}
