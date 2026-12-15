import Link from "next/link";
import { sql } from "@/lib/db";
import { TeacherHeader } from "./header";
import { dayIn, shiftDay } from "@/lib/today";
import { childTimeZones } from "@/lib/family-time-zone";
import { requireTeacher } from "@/lib/teacher-access";
import { goalProgressLabel } from "@/lib/progress-pct";
import { shownError } from "@/lib/form-error";
import { isUuid } from "@/lib/ids";
import { countText } from "@/lib/goal-pages";
import { clip } from "@/lib/form-text";
import { dueLabel } from "@/lib/due-label";

export const metadata = { title: "Teacher" };

const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

/** P565: a class with this many kids or fewer shows its assignment kid lists open (no Show/Hide toggle). */
const AUTO_OPEN_MAX_KIDS = 40;

export default async function TeacherPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; es?: string; added?: string; removed?: string; created?: string; show?: string }>;
}) {
  const params = await searchParams;
  const formError = shownError(params.error, params.es);
  const teacher = await requireTeacher();
  const db = sql();
  // P158/P200: confirmation after createAssignment. ?added=<assignment id>; the title is looked up for this
  // teacher's own assignment, never taken from the URL. A failed lookup gives the generic message.
  let added: { title: string | null } | null = null;
  if (isUuid(String(params.added ?? ""))) {
    added = { title: null };
    try {
      const rows = (await db`
        SELECT a.title FROM assignments a JOIN classes cl ON cl.id = a.class_id
        WHERE a.id = ${String(params.added)}::uuid AND cl.teacher_user_id = ${teacher.user_id}::uuid
        LIMIT 1
      `) as { title: string }[];
      const title = clip(String(rows[0]?.title ?? "").trim(), 60);
      if (title) added = { title };
    } catch {
      // lookup failed: generic message
    }
  }

  const todayRow = await db`SELECT (now() AT TIME ZONE 'America/New_York')::date::text AS today`;
  const today = String((todayRow[0] as { today: string }).today);

  const classes = (await db`
    SELECT id, name, code
    FROM classes
    WHERE teacher_user_id = ${teacher.user_id}::uuid
    ORDER BY created_at
  `) as { id: string; name: string; code: string | null }[];
  const enrollments = (await db`
    SELECT e.class_id::text AS class_id, c.id::text AS child_id, c.display_name
    FROM enrollments e
    JOIN classes cl ON cl.id = e.class_id
    JOIN children c ON c.id = e.child_id
    WHERE cl.teacher_user_id = ${teacher.user_id}::uuid
    ORDER BY c.display_name
  `) as { class_id: string; child_id: string; display_name: string }[];
  const assignments = (await db`
    SELECT a.id::text AS id, a.class_id::text AS class_id, a.title,
           a.criteria_type, (a.criteria_json->>'pages')::int AS pages,
           a.book_id::text AS book_id, b.title AS book_title,
           a.due_date::text AS due_date
    FROM assignments a
    JOIN classes cl ON cl.id = a.class_id
    JOIN books b ON b.id = a.book_id
    WHERE cl.teacher_user_id = ${teacher.user_id}::uuid
    ORDER BY a.due_date NULLS LAST, a.created_at
  `) as {
    id: string;
    class_id: string;
    title: string;
    criteria_type: string;
    pages: number | null;
    book_id: string;
    book_title: string;
    due_date: string | null;
  }[];
  // Progress and shelf status for enrolled kids, even from other families.
  // Scoped to books assigned in this teacher's classes — no other reading.
  const progress = (await db`
    SELECT DISTINCT p.child_id::text AS child_id, p.book_id::text AS book_id,
           p.max_location,
           COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations
    FROM progress p
    JOIN books b ON b.id = p.book_id
    JOIN enrollments e ON e.child_id = p.child_id
    JOIN classes cl ON cl.id = e.class_id
    JOIN assignments a ON a.class_id = cl.id AND a.book_id = p.book_id
    WHERE cl.teacher_user_id = ${teacher.user_id}::uuid
  `) as {
    child_id: string;
    book_id: string;
    max_location: number;
    total_locations: number;
  }[];
  const owned = (await db`
    SELECT DISTINCT kb.child_id::text AS child_id, kb.book_id::text AS book_id
    FROM kid_books kb
    JOIN enrollments e ON e.child_id = kb.child_id
    JOIN classes cl ON cl.id = e.class_id
    JOIN assignments a ON a.class_id = cl.id AND a.book_id = kb.book_id
    WHERE cl.teacher_user_id = ${teacher.user_id}::uuid
  `) as { child_id: string; book_id: string }[];
  const ownedSet = new Set(owned.map((o) => `${o.child_id}:${o.book_id}`));
  // P547: progress looked up by kid and book (the first row, as .find gave), instead of scanning every row for
  // every kid of every assignment. Same rows, same answers.
  const progressByKidBook = new Map<string, (typeof progress)[number]>();
  for (const p of progress) {
    const key = `${p.child_id}:${p.book_id}`;
    if (!progressByKidBook.has(key)) progressByKidBook.set(key, p);
  }
  const progressFor = (childId: string, bookId: string) => progressByKidBook.get(`${childId}:${bookId}`);
  // P368 (Matt): "today" and overdue follow each kid's own time zone, the same source the teacher's kid page
  // uses (childTimeZone). A kid with no zone, or a failed read, falls back to the New York day.
  const kidZones = await childTimeZones(enrollments.map((e) => e.child_id));
  // P547: each kid's day is worked out once per page view (it was recomputed thousands of times on a big class).
  const kidDays = new Map<string, string>();
  const todayFor = (childId: string) => {
    let day = kidDays.get(childId);
    if (day === undefined) {
      const zone = kidZones.get(childId);
      day = zone ? dayIn(zone) : today;
      kidDays.set(childId, day);
    }
    return day;
  };
  // An assignment's own heading says "overdue" as soon as any enrolled kid's day has passed the due date.
  const headingToday = (kids: { child_id: string }[]) =>
    kids.reduce((latest, kid) => (todayFor(kid.child_id) > latest ? todayFor(kid.child_id) : latest), kids.length ? todayFor(kids[0].child_id) : today);

  return (
    <main>
      <TeacherHeader dual={teacher.dual} />
      <h1>Teacher</h1>
      {formError && <div className="warning" role="alert">{formError}</div>}
      {params.removed === "assignment" && <div className="banner unlocked" role="status">Assignment removed.</div>}
      {params.removed === "class" && <div className="banner unlocked" role="status">Class removed.</div>}
      {/* P461: confirmation after createClass. */}
      {params.created === "class" && <div className="banner unlocked" role="status">Class created.</div>}
      {added && (
        <div className="banner unlocked" role="status">{added.title ? <>Assignment {added.title} added.</> : <>Assignment added.</>}</div>
      )}
      <p>Create a class and share its join code. Kids enter the code on their own page to join. A parent can also enter it on their Classes page.</p>

      <div className="card">
        <h2>New class</h2>
        <p>
          <Link href="/teacher/class/new">Create a class</Link>
        </p>
      </div>

      {classes.length === 0 ? (
        <div className="card">
          <p>No classes yet.</p>
        </div>
      ) : (
        classes.map((klass) => {
          const enrolled = enrollments.filter((e) => e.class_id === klass.id);
          const code = klass.code || "";
          const classAssignments = assignments.filter((a) => a.class_id === klass.id);
          let overdueCount = 0;
          let allDone = classAssignments.length > 0 && enrolled.length > 0;
          const dueByDay = new Map<string, "overdue" | "done" | "open">();
          for (const assignment of classAssignments) {
            let anyOverdue = false;
            let assignmentDone = enrolled.length > 0;
            for (const kid of enrolled) {
              const row = progressFor(kid.child_id, assignment.book_id);
              const max = Number(row?.max_location ?? 0);
              const total = Number(row?.total_locations ?? 0);
              const done =
                assignment.criteria_type === "finish_book"
                  ? total > 0 && max >= total - 1
                  : max >= Number(assignment.pages ?? 0);
              if (!done) {
                assignmentDone = false;
                allDone = false;
              }
              if (!done && assignment.due_date && assignment.due_date < todayFor(kid.child_id)) {
                overdueCount += 1;
                anyOverdue = true;
              }
            }
            if (!assignment.due_date) continue;
            const status: "overdue" | "done" | "open" = anyOverdue
              ? "overdue"
              : assignmentDone
                ? "done"
                : "open";
            const existing = dueByDay.get(assignment.due_date);
            const next =
              existing === "overdue" || status === "overdue"
                ? "overdue"
                : existing === "done" && status === "done"
                  ? "done"
                  : status === "done" && !existing
                    ? "done"
                    : "open";
            dueByDay.set(assignment.due_date, next);
          }
          const classStatus: "overdue" | "done" | "open" =
            overdueCount > 0 ? "overdue" : allDone ? "done" : "open";
          const classHeadingToday = headingToday(enrolled); // P547: once per class (same for every assignment)
          // P563 (LIT-107 #5): the week strip is centred on and highlights the class's own day (the latest day among its
          // kids' time zones, the same day the assignment headings use), not New York's. An empty class uses New York.
          const days = Array.from({ length: 7 }, (_, i) => shiftDay(classHeadingToday, i - 3));
          // P565 (Matt): classes of AUTO_OPEN_MAX_KIDS kids or fewer show every assignment's kid list open, with no
          // Show/Hide toggle; bigger classes keep the P560 collapsed lists.
          const autoOpen = enrolled.length <= AUTO_OPEN_MAX_KIDS;
          return (
            <div key={klass.id} className="card">
              <h2 id={`class-${klass.id}`} className={classStatus === "overdue" ? "overdue" : classStatus === "done" ? "unlocked" : ""}>
                {klass.name}
                {code ? <span className="muted"> · code {code}</span> : null}
              </h2>
              <p className="kid-meta muted">
                {countText(enrolled.length, "kid")} · {countText(classAssignments.length, "assignment")}{" · "}
                <span className={overdueCount > 0 ? "overdue" : "unlocked"}>
                  {overdueCount} overdue
                </span>
              </p>
              <div className="week">
                {days.map((day) => {
                  const label = WEEKDAY[new Date(day + "T12:00:00").getDay()];
                  const status = dueByDay.get(day);
                  const isToday = day === classHeadingToday;
                  return (
                    <div key={day} className={`day${isToday ? " today" : ""}`}>
                      {label}
                      {status && (
                        <small className={status === "overdue" ? "overdue" : status === "done" ? "unlocked" : ""}>
                          •
                        </small>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="legend">
                <span><span className="swatch unlocked">•</span> finished</span>
                <span><span className="swatch overdue">•</span> overdue</span>
                <span><span className="swatch">•</span> open</span>
              </div>

              <p className="section-head" style={{ marginTop: "1rem" }}>Kids</p>
              {enrolled.length === 0 ? (
                <p className="muted">No kids enrolled yet.</p>
              ) : (
                <ul className="reward-list">
                  {enrolled.map((kid) => {
                    return (
                      <li key={kid.child_id}>
                        <Link href={`/teacher/kid/${kid.child_id}`}>{kid.display_name}</Link>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p style={{ marginTop: "0.5rem" }}>
                <Link href={`/teacher/class/${klass.id}/add`}>Class administration</Link>
              </p>

              <p style={{ display: "flex", alignItems: "baseline", gap: "1.25rem", flexWrap: "wrap", marginTop: "1rem" }}>
                <span className="section-head" style={{ margin: 0 }}>Assignments</span>
                <Link href={`/teacher/class/${klass.id}/assign`}>Add an assignment</Link>
              </p>
              {classAssignments.length === 0 && <p className="muted">No assignments yet.</p>}
              {classAssignments.map((assignment) => {
                let overdueKids = 0;
                let doneKids = 0;
                let allDone = enrolled.length > 0;
                for (const kid of enrolled) {
                  const row = progressFor(kid.child_id, assignment.book_id);
                  const max = Number(row?.max_location ?? 0);
                  const total = Number(row?.total_locations ?? 0);
                  const done =
                    assignment.criteria_type === "finish_book"
                      ? total > 0 && max >= total - 1
                      : max >= Number(assignment.pages ?? 0);
                  if (done) doneKids += 1;
                  if (!done) allDone = false;
                  if (!done && assignment.due_date && assignment.due_date < todayFor(kid.child_id)) overdueKids += 1;
                }
                const status: "overdue" | "done" | "open" = overdueKids > 0
                  ? "overdue"
                  : allDone
                    ? "done"
                    : "open";
                const due = dueLabel(assignment.due_date, classHeadingToday, status === "done");
                // P560 (LIT-107 #2), P565: in a class over AUTO_OPEN_MAX_KIDS kids, each assignment's kid list starts
                // collapsed and is rendered only when the teacher opens it (?show=<assignment id>, one at a time). A 500-kid class with 60 assignments rendered every
                // kid row for every assignment (about 2.5 MB). The counts above still cover every kid.
                const open = autoOpen || params.show === assignment.id;
                return (
                  <div key={assignment.id} id={`assignment-${assignment.id}`} className="kid-block">
                    <p className={`group-head${status === "overdue" ? " overdue" : status === "done" ? " unlocked" : ""}`}>
                      {assignment.title}
                      {due ? ` · ${due}` : ""}
                    </p>
                    <p className="kid-meta muted">
                      {assignment.book_title}
                      {enrolled.length > 0 ? ` · ${doneKids} of ${enrolled.length} done` : ""}
                      {" · "}
                      <span className={overdueKids > 0 ? "overdue" : "unlocked"}>
                        {overdueKids} overdue
                      </span>
                    </p>
                    <p>
                      <Link href={`/teacher/assignment/${assignment.id}/edit`}>Edit assignment</Link>
                    </p>
                    {enrolled.length === 0 ? (
                      <p className="muted">No kids enrolled yet.</p>
                    ) : !open ? (
                      <p>
                        <Link href={`/teacher?show=${assignment.id}#assignment-${assignment.id}`}>Show kids ({enrolled.length})</Link>
                      </p>
                    ) : (
                      <>
                      {!autoOpen && (
                        <p>
                          <Link href={`/teacher#assignment-${assignment.id}`}>Hide kids</Link>
                        </p>
                      )}
                      <ul className="reward-list">
                        {enrolled.map((kid) => {
                          const owns = ownedSet.has(`${kid.child_id}:${assignment.book_id}`);
                          const row = progressFor(kid.child_id, assignment.book_id);
                          const max = Number(row?.max_location ?? 0);
                          const total = Number(row?.total_locations ?? 0);
                          const done =
                            assignment.criteria_type === "finish_book"
                              ? total > 0 && max >= total - 1
                              : max >= Number(assignment.pages ?? 0);
                          const overdue = !done && !!assignment.due_date && assignment.due_date < todayFor(kid.child_id);
                          const shown = goalProgressLabel(
                            assignment.criteria_type,
                            max,
                            assignment.criteria_type === "finish_book" ? total : Number(assignment.pages ?? 0)
                          );
                          const kidDue = dueLabel(assignment.due_date, todayFor(kid.child_id), done);
                          const started = max > 0;
                          const label = !owns
                            ? "locked"
                            : done
                              ? "done"
                              : started
                                ? "in progress"
                                : "not started";
                          const statusClass = done ? "unlocked" : overdue ? "overdue" : "";
                          return (
                            <li key={kid.child_id}>
                              {kid.display_name}
                              {kidDue ? ` · ${kidDue}` : ""}
                              {!owns && " · not on reader"}
                              {" — "}
                              <span className={statusClass}>{label}</span>
                              {owns && !done && started ? ` · ${shown}` : ""}
                            </li>
                          );
                        })}
                      </ul>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })
      )}
      <p className="muted" style={{ marginTop: "2rem" }}>
        <Link href="/teacher/delete">Delete account</Link>
      </p>
    </main>
  );
}
