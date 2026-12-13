import { countText, dailyGoalPages } from "@/lib/goal-pages";
import { notFound, redirect } from "next/navigation";
import { TeacherHeader } from "../../header";
import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { dayIn } from "@/lib/today";
import { childTimeZone } from "@/lib/family-time-zone";
import { enrolledKid, teacherUser } from "@/lib/teacher-access";
import { ensurePageLog } from "@/lib/page-log";
import { goalProgressLabel } from "@/lib/progress-pct";

const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

function daysUntil(due: string, today: string) {
  return Math.round(
    (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000
  );
}

function dueLabel(due: string | null, today: string, done: boolean) {
  if (!due) return "";
  const days = daysUntil(due, today);
  if (done) return `due ${due}`;
  if (days < 0) return `due ${due} · overdue`;
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow · 1 day left";
  return `due ${due} · ${days} days left`;
}

function lastSevenDays(timeZone: string) {
  return Array.from({ length: 7 }, (_, i) => dayIn(timeZone, i - 6));
}

export async function generateMetadata({
  params
}: {
  params: Promise<{ childId: string }>;
}) {
  const { childId } = await params;
  if (!isUuid(childId)) return { title: "Kid progress" };
  const { userId } = await auth();
  if (!userId) return { title: "Kid progress" };
  const teacher = await teacherUser();
  const kid = await enrolledKid(teacher.id, childId);
  if (!kid) return { title: "Kid progress" };
  return { title: `${kid.display_name}'s progress` };
}

export default async function TeacherKidPage({
  params
}: {
  params: Promise<{ childId: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { childId } = await params;
  if (!isUuid(childId)) notFound();
  const teacher = await teacherUser();
  const db = sql();
  await ensurePageLog();

  const kid = await enrolledKid(teacher.id, childId);
  if (!kid) notFound();
  const goal = dailyGoalPages(kid.daily_goal_pages);

  // P186: the kid's reading days follow their family's time zone.
  const timeZone = await childTimeZone(childId);
  const today = dayIn(timeZone);
  const days = lastSevenDays(timeZone);

  const assignments = (await db`
    SELECT cl.name AS class_name, a.title, a.criteria_type,
           (a.criteria_json->>'pages')::int AS pages,
           a.due_date::text AS due_date,
           a.book_id::text AS book_id, b.title AS book_title,
           COALESCE(p.max_location, 0) AS max_location,
           COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations
    FROM enrollments e
    JOIN classes cl ON cl.id = e.class_id
    JOIN assignments a ON a.class_id = cl.id
    JOIN books b ON b.id = a.book_id
    LEFT JOIN progress p ON p.child_id = e.child_id AND p.book_id = a.book_id
    WHERE e.child_id = ${kid.id}::uuid
      AND cl.teacher_user_id = ${teacher.id}::uuid
    ORDER BY a.due_date NULLS LAST, a.created_at
  `) as {
    class_name: string;
    title: string;
    criteria_type: string;
    pages: number | null;
    due_date: string | null;
    book_id: string;
    book_title: string;
    max_location: number;
    total_locations: number;
  }[];

  const log = (await db`
    SELECT day::text AS day, SUM(pages)::int AS pages
    FROM page_log
    WHERE child_id = ${kid.id}::uuid
      AND day >= ${days[0]}::date
    GROUP BY day
  `) as { day: string; pages: number }[];
  const byDay = new Map(log.map((entry) => [entry.day, Number(entry.pages)]));
  const todayPages = byDay.get(today) ?? 0;

  const ownedRows = (await db`
    SELECT DISTINCT kb.book_id::text AS book_id
    FROM kid_books kb
    JOIN assignments a ON a.book_id = kb.book_id
    JOIN classes cl ON cl.id = a.class_id
    JOIN enrollments e ON e.class_id = cl.id AND e.child_id = kb.child_id
    WHERE kb.child_id = ${kid.id}::uuid
      AND cl.teacher_user_id = ${teacher.id}::uuid
  `) as { book_id: string }[];
  const ownedSet = new Set(ownedRows.map((r) => r.book_id));

  let overdueCount = 0;
  const dueByDay = new Map<string, "overdue" | "done" | "open">();
  for (const assignment of assignments) {
    const max = Number(assignment.max_location);
    const total = Number(assignment.total_locations);
    const target = Number(assignment.pages ?? 0);
    const done =
      assignment.criteria_type === "finish_book"
        ? total > 0 && max >= total - 1
        : max >= target;
    if (!done && assignment.due_date && assignment.due_date < today) overdueCount += 1;
    if (!assignment.due_date) continue;
    const status: "overdue" | "done" | "open" = done
      ? "done"
      : assignment.due_date < today
        ? "overdue"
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
  const todayMet = todayPages >= goal;

  return (
    <main>
      <TeacherHeader dual={teacher.dual} />
      <h1 style={{ color: "var(--ink)" }}>
        {kid.display_name}
      </h1>
      <p className={todayMet ? "unlocked" : "muted"}>
        Today: {countText(todayPages, "page")} · goal {goal}
      </p>

      {assignments.length > 0 && (
        <div className="card">
          <h2>Assignments</h2>
          <p className="muted">
            {countText(assignments.length, "assignment")}{" · "}
            <span className={overdueCount > 0 ? "overdue" : "unlocked"}>
              {overdueCount} overdue
            </span>
          </p>
          {assignments.map((assignment, i) => {
            const owns = ownedSet.has(assignment.book_id);
            const max = Number(assignment.max_location);
            const total = Number(assignment.total_locations);
            const target = Number(assignment.pages ?? 0);
            const done =
              assignment.criteria_type === "finish_book"
                ? total > 0 && max >= total - 1
                : max >= target;
            const overdue = !done && !!assignment.due_date && assignment.due_date < today;
            const shown = goalProgressLabel(
              assignment.criteria_type,
              max,
              assignment.criteria_type === "finish_book" ? total : target
            );
            const due = dueLabel(assignment.due_date, today, done);
            const statusClass = done ? "unlocked" : overdue ? "overdue" : "";
            return (
              <div key={`${assignment.class_name}-${assignment.title}-${i}`} className="progress-row">
                <div className="progress-meta">
                  <span className={statusClass}>
                    {assignment.class_name}: {assignment.title} · {assignment.book_title}
                    {due ? ` · ${due}` : ""}
                    {!owns && <span className="muted"> · not on reader</span>}
                  </span>
                  {" · "}
                  <span className={statusClass}>{owns ? (done ? "done" : shown) : "locked"}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* P431: with no assignments in this teacher's classes the Assignments card used to vanish with no word
          (the dashboard and, since P425, the parent page say so). */}
      {assignments.length === 0 && (
        <div className="card">
          <h2>Assignments</h2>
          <p className="muted">No assignments yet.</p>
        </div>
      )}

      <div className="card">
        <h2>This week</h2>
        <div className="week">
          {days.map((day) => {
            const pages = byDay.get(day) ?? 0;
            const label = WEEKDAY[new Date(day + "T12:00:00").getDay()];
            const status = dueByDay.get(day);
            const isToday = day === today;
            return (
              <div key={day} className={`day${pages >= goal ? " on" : ""}${isToday ? " today" : ""}`}>
                <div className="dot">{pages > 0 ? pages : ""}</div>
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
      </div>
    </main>
  );
}
