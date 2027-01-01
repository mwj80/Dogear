import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { dayIn, dayOfIn, weekdayOf } from "@/lib/today";
import { childTimeZone } from "@/lib/family-time-zone";
import { chartCount, countText, dailyGoalPages, pagesText } from "@/lib/goal-pages";
import { ensureHousehold } from "@/lib/ensure-household";
import { isLegacyDual } from "@/lib/teacher-access";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensurePageLog } from "@/lib/page-log";
import { activePaidRewardsPassingCheck, streakEndingToday } from "@/lib/check-unlocks";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import CopyCode from "@/app/copy-code";
import { PriorityAlerts, missingBookAlerts, bookAlert } from "../../priority-alerts";
import { shownError } from "@/lib/form-error";
import { paidUnlocksToday, parentDailyLimitMessage, waitingOnDailyLimit } from "@/lib/daily-unlock-wait";
import { dueLabel } from "@/lib/due-label";
import { rewardDisplayName } from "@/lib/reward-text";
import { AssignmentRewardLink } from "../../assignment-reward-link";
import { BackLink } from "@/app/back-link";

const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

function criteriaLabel(
  type: string,
  pages: number | null,
  title: string | null,
  scope: string,
  mode: string | null,
  days: number | null
) {
  if (type === "daily_streak") {
    const where = scope === "any" ? "in any book" : `in ${title}`;
    return `${countText(pages, "page")} a day for ${countText(days, "day")} ${where}`;
  }
  if (scope === "any") return `${pagesText(Number(pages))} in any book`;
  if (type === "finish_book") return `finish ${title}`;
  if (mode === "read") return `${pagesText(Number(pages))} in ${title}`;
  return `page ${pages} in ${title}`;
}

export async function generateMetadata({
  params
}: {
  params: Promise<{ childId: string }>;
}) {
  const { childId } = await params;
  if (!isUuid(childId)) return { title: "Kid progress" };
  // P148: the page title shows the kid's name only to the parent who owns the kid (it used to look the
  // name up for any signed-in account that knew the id).
  const { userId } = await auth();
  if (!userId) return { title: "Kid progress" };
  const rows = await sql()`
    SELECT c.display_name
    FROM children c
    JOIN households h ON h.id = c.household_id
    JOIN users u ON u.id = h.parent_user_id
    WHERE c.id = ${childId}::uuid AND u.clerk_user_id = ${userId}
    LIMIT 1
  `;
  const name = (rows[0] as { display_name?: string } | undefined)?.display_name;
  return { title: name ? `${name}'s progress` : "Kid progress" };
}

export default async function KidProgressPage({
  params,
  searchParams
}: {
  params: Promise<{ childId: string }>;
  searchParams: Promise<{ error?: string; es?: string; added?: string }>;
}) {
  const errorParams = await searchParams;
  const formError = shownError(errorParams.error, errorParams.es);
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { childId } = await params;
  if (!isUuid(childId)) notFound();
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensurePageLog();

  const kids = await db`
    SELECT id, display_name, daily_goal_pages
    FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  if (!kids[0]) notFound();
  const kid = kids[0] as {
    id: string;
    display_name: string;
    daily_goal_pages: number;
  };
  const goal = dailyGoalPages(kid.daily_goal_pages);

  // P186: reading days follow the family's time zone.
  const timeZone = await childTimeZone(kid.id);
  const today = dayIn(timeZone);
  const monthStart = `${today.slice(0, 7)}-01`;

  const log = (await db`
    SELECT day::text AS day, book_id::text AS book_id, SUM(pages)::int AS pages
    FROM page_log
    WHERE child_id = ${kid.id}::uuid
    GROUP BY day, book_id
  `) as { day: string; book_id: string; pages: number }[];
  const byDay = new Map<string, number>();
  const byBook = new Map<string, number>();
  let across = 0;
  for (const entry of log) {
    const pages = Number(entry.pages);
    byDay.set(entry.day, (byDay.get(entry.day) ?? 0) + pages);
    byBook.set(entry.book_id, (byBook.get(entry.book_id) ?? 0) + pages);
    across += pages;
  }

  const progress = (await db`
    SELECT p.book_id::text AS book_id, b.title, p.max_location,
           COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations
    FROM progress p
    JOIN books b ON b.id = p.book_id
    WHERE p.child_id = ${kid.id}::uuid
    ORDER BY p.updated_at DESC
  `) as {
    book_id: string;
    title: string;
    max_location: number;
    total_locations: number;
  }[];
  const progressByBook = new Map(progress.map((p) => [p.book_id, p]));
  const shelfRows = (await db`
    SELECT b.id::text AS book_id, b.title
    FROM kid_books kb
    JOIN books b ON b.id = kb.book_id
    WHERE kb.child_id = ${kid.id}::uuid
    ORDER BY b.title
  `) as { book_id: string; title: string }[];
  const shelfBooks = [
    ...progress,
    ...shelfRows
      .filter((row) => !progressByBook.has(row.book_id))
      .map((row) => ({
        book_id: row.book_id,
        title: row.title,
        max_location: 0,
        total_locations: 0
      }))
  ];

  const assignments = (await db`
    SELECT cl.id::text AS class_id, cl.name AS class_name, a.title, a.criteria_type,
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
    ORDER BY a.due_date NULLS LAST, a.created_at
  `) as {
    class_id: string;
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
  // P425: a class the kid is in that has no assignments yet was missing here (only classes with assignments were
  // listed), the same gap P130 closed on Kid Home. Told apart by id, like P363/P364.
  const enrolledClasses = (await db`
    SELECT cl.id::text AS class_id, cl.name AS class_name
    FROM enrollments e JOIN classes cl ON cl.id = e.class_id
    WHERE e.child_id = ${kid.id}::uuid
    ORDER BY cl.name, cl.id
  `) as { class_id: string; class_name: string }[];
  const emptyClasses = enrolledClasses.filter((c) => !assignments.some((a) => a.class_id === c.class_id));

  const rewards = (await db`
    SELECT r.id, r.face_value, r.status, r.criteria_type, r.scope, r.cost_cents, r.reward_type,
           r.book_id::text AS book_id,
           (r.criteria_json->>'pages')::int AS pages,
           (r.criteria_json->>'days')::int AS days,
           r.criteria_json->>'mode' AS mode,
           (r.criteria_json->>'pages_at_create')::int AS pages_at_create,
           r.created_at::text AS created_at,
           r.unlocked_at::text AS unlocked_at,
           r.kid_hidden_at::text AS kid_hidden_at,
           r.used_at::text AS used_at,
           b.title,
           rr.code
    FROM rewards r
    LEFT JOIN books b ON b.id = r.book_id
    LEFT JOIN reward_releases rr ON rr.reward_id = r.id
    WHERE r.child_id = ${kid.id}::uuid
    ORDER BY r.status, r.created_at
  `) as {
    id: string;
    face_value: string;
    status: string;
    criteria_type: string;
    scope: string;
    cost_cents: number | null;
    reward_type: string | null;
    book_id: string | null;
    pages: number | null;
    days: number | null;
    mode: string | null;
    pages_at_create: number | null;
    created_at: string | null;
    created_day: string | null;
    unlocked_at: string | null;
    kid_hidden_at: string | null;
    used_at: string | null;
    title: string | null;
    code: string | null;
  }[];
  const paidToday = paidUnlocksToday(rewards);
  // P206: the message only shows for a reward the unlock check would unlock but for the daily limit (same tests as the check).
  const passingCheck = paidToday > 0 && rewards.some((r) => r.status === "active") ? await activePaidRewardsPassingCheck(kid.id) : new Set<string>();
  // P186: the day a streak reward started counts in the family's time zone.
  for (const reward of rewards) reward.created_day = dayOfIn(timeZone, reward.created_at) || null;

  const start = new Date(`${monthStart}T00:00:00Z`);
  const monthDays = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  const cells: { day: string | null; pages: number }[] = [];
  for (let i = 0; i < start.getUTCDay(); i++) cells.push({ day: null, pages: 0 });
  for (let n = 1; n <= monthDays; n++) {
    const day = `${today.slice(0, 7)}-${String(n).padStart(2, "0")}`;
    cells.push({ day, pages: byDay.get(day) ?? 0 });
  }
  const monthLabel = start.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const last14 = Array.from({ length: 14 }, (_, i) => {
    const day = dayIn(timeZone, i - 13);
    return {
      day,
      // P586: single-letter weekday with the date number, readable on a phone.
      label: WEEKDAY[weekdayOf(day)].slice(0, 1),
      dateNum: Number(day.slice(8, 10)),
      pages: byDay.get(day) ?? 0,
      isToday: day === today
    };
  });
  const chartMax = Math.max(goal, ...last14.map((d) => d.pages), 1);
  const dueByDay = new Map<string, "overdue" | "done" | "open">();
  for (const assignment of assignments) {
    const max = Number(assignment.max_location);
    const total = Number(assignment.total_locations);
    const target = Number(assignment.pages ?? 0);
    const done =
      assignment.criteria_type === "finish_book"
        ? total > 0 && max >= total - 1
        : max >= target;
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
  // P364: classes are told apart by id, not name (two classes called "Reading" used to merge into one group).
  const classIds = [...new Set(assignments.map((a) => a.class_id))];
  const classStatuses = classIds.map((id) => {
    const rows = assignments.filter((a) => a.class_id === id);
    const name = rows[0]?.class_name ?? "";
    let classOverdue = 0;
    let classDone = rows.length > 0;
    for (const assignment of rows) {
      const max = Number(assignment.max_location);
      const total = Number(assignment.total_locations);
      const target = Number(assignment.pages ?? 0);
      const done =
        assignment.criteria_type === "finish_book"
          ? total > 0 && max >= total - 1
          : max >= target;
      if (!done) classDone = false;
      if (!done && assignment.due_date && assignment.due_date < today) classOverdue += 1;
    }
    const status: "overdue" | "done" | "open" = classOverdue > 0
      ? "overdue"
      : classDone
        ? "done"
        : "open";
    return { id, name, status, overdue: classOverdue, assignments: rows.length };
  });

  const missing = await missingBookAlerts(household.household_id, kid.id);
  const alerts = missing
    .map((row) => bookAlert(row, today, Number(household.pot_available_cents), `/parent/kid/${kid.id}`))
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.text.localeCompare(b.text));

  const userRows = await sql()`SELECT id FROM users WHERE clerk_user_id = ${userId} LIMIT 1`;
  const internalId = (userRows[0] as { id?: string } | undefined)?.id;
  const dual = internalId ? await isLegacyDual(internalId) : false;

  // P460: a book added from this page's Needs attention alert returns here with ?added=<book id>;
  // show the same confirmation the shop shows. The title comes from this family's own shelf, never from the URL.
  let addedTitle: string | null = null;
  let showAdded = false;
  if (isUuid(String(errorParams.added ?? ""))) {
    showAdded = true;
    try {
      const addedRows = (await sql()`
        SELECT b.title FROM books b
        WHERE b.id = ${String(errorParams.added)}::uuid
          AND EXISTS (SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
                      WHERE kb.book_id = b.id AND c.household_id = ${household.household_id}::uuid)
        LIMIT 1
      `) as { title: string }[];
      if (addedRows[0]) addedTitle = String(addedRows[0].title ?? "").trim() || null;
    } catch {
      // lookup failed: the generic message below
    }
  }

  return (
    <main>
      <header className="top">
        <BackLink href="/parent" place="parent" />
        <Link href={`/kid/${kid.id}`}>See kid view</Link>
        {dual && <Link href="/teacher">Teacher</Link>}
      </header>
      <h1 style={{ color: "var(--ink)" }}>
        {kid.display_name}
      </h1>
      {formError && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">{formError}</p>
        </div>
      )}
      {/* P460: confirmation after adding a book from the Needs attention alert (same wording as the shop). */}
      {showAdded && (
        <div className="warning" role="status" style={{ borderColor: "#2e7d32", color: "#2e7d32" }}>
          {addedTitle
            ? <>Added {addedTitle} to your family library. All your kids can read it.</>
            : <>Book added to your family library.</>}
        </div>
      )}
      <PriorityAlerts alerts={alerts} />
      <p>Colored days met the goal. A green dot is finished. A red dot is overdue.</p>

      {(assignments.length > 0 || emptyClasses.length > 0) && (
        <div className="card">
          <h2>Classes</h2>
          {classIds.map((classId) => {
            const classItems = assignments.filter((a) => a.class_id === classId);
            const className = classItems[0]?.class_name ?? "";
            const summary = classStatuses.find((k) => k.id === classId);
            const classStatus = summary?.status ?? "open";
            const classOverdue = summary?.overdue ?? 0;
            return (
              <div key={classId}>
                <p className={`group-head${classStatus === "overdue" ? " overdue" : classStatus === "done" ? " unlocked" : ""}`}>
                  {className}
                  <span className={`count${classOverdue > 0 ? " overdue" : " unlocked"}`}>
                    {" · "}
                    {classOverdue} overdue
                  </span>
                </p>
                <ul className="reward-list">
                  {classItems.map((assignment, i) => {
                    const max = Number(assignment.max_location);
                    const total = Number(assignment.total_locations);
                    const target = Number(assignment.pages ?? 0);
                    const done =
                      assignment.criteria_type === "finish_book"
                        ? total > 0 && max >= total - 1
                        : max >= target;
                    const overdue = !done && !!assignment.due_date && assignment.due_date < today;
                    const shown = goalProgressLabel(assignment.criteria_type, max, assignment.criteria_type === "finish_book" ? total : target);
                    const due = dueLabel(assignment.due_date, today, done);
                    return (
                      <li
                        key={`${assignment.class_name}-${assignment.title}-${i}`}
                        className={done ? "unlocked" : overdue ? "overdue" : ""}
                        style={{ padding: "0.5rem 0" }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "0.5rem 1rem" }}>
                          <span style={{ flex: "1 1 16rem", overflowWrap: "anywhere" }}>
                            {assignment.title} · {assignment.book_title}
                            {due ? ` · ${due}` : ""} — {done ? "done" : shown}
                          </span>
                          <AssignmentRewardLink childId={kid.id} assignment={assignment} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          {emptyClasses.length > 0 && (
            <ul className="reward-list">
              {emptyClasses.map((c) => (
                <li key={c.class_id}>
                  {c.class_name} <span className="muted">· no assignments yet</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="card">
        <h2>Last 14 days</h2>
        <p className="muted">Pages read. Green bars met the {goal}-page goal.</p>
        <div className="chart">
          {last14.map((d) => {
            const met = d.pages >= goal;
            return (
              <div key={d.day} className={`chart-col${d.isToday ? " today" : ""}`}>
                <div className="chart-track">
                  <div
                    className={`chart-bar${met ? " on" : ""}`}
                    style={{ height: `${d.pages > 0 ? Math.max(Math.round((d.pages / chartMax) * 100), 8) : 0}px` }}
                    title={countText(d.pages, "page")}
                  />
                </div>
                <span className="chart-count">{chartCount(d.pages)}</span>
                <span className="chart-day">{d.label}<small>{d.dateNum}</small></span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="card">
        <h2>{monthLabel}</h2>
        <div className="cal-head">
          {WEEKDAY.map((label) => (
            <div key={label}>{label}</div>
          ))}
        </div>
        <div className="cal">
          {cells.map((cell, i) => {
            const status = cell.day ? dueByDay.get(cell.day) : undefined;
            const isToday = cell.day === today;
            const on = cell.day && cell.pages >= goal;
            return (
              <div
                key={cell.day ?? `pad-${i}`}
                className={`cal-day${on ? " on" : ""}${isToday ? " today" : ""}`}
              >
                {cell.day ? (
                  <>
                    <span>{Number(cell.day.slice(8))}</span>
                    <small>{cell.pages || ""}</small>
                    {status && (
                      <small className={status === "overdue" ? "overdue" : status === "done" ? "unlocked" : ""}>
                        •
                      </small>
                    )}
                  </>
                ) : null}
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

      <div className="card">
        <h2>Rewards</h2>
        {rewards.length === 0 ? (
          <p>No rewards yet.</p>
        ) : (
          rewards.map((reward) => {
            const target =
              reward.criteria_type === "daily_streak"
                ? Number(reward.days ?? 0)
                : reward.criteria_type === "finish_book"
                  ? Number(progressByBook.get(reward.book_id ?? "")?.total_locations ?? 0)
                  : Number(reward.pages ?? 0);
            let current = 0;
            if (reward.criteria_type === "daily_streak") {
              const source = new Map<string, number>();
              for (const entry of log) {
                if (reward.created_day && entry.day < reward.created_day) continue;
                if (reward.scope === "any" || entry.book_id === reward.book_id) {
                  source.set(entry.day, (source.get(entry.day) ?? 0) + Number(entry.pages));
                }
              }
              current = streakEndingToday(source, today, Number(reward.pages ?? 0));
            } else if (reward.criteria_type === "finish_book") {
              current = Number(progressByBook.get(reward.book_id ?? "")?.max_location ?? 0);
            } else if (reward.scope === "any") {
              current = Math.max(0, across - Number(reward.pages_at_create ?? 0));
            } else if (reward.mode === "read") {
              current = Math.max(0, (byBook.get(reward.book_id ?? "") ?? 0) - Number(reward.pages_at_create ?? 0));
            } else {
              current = Number(progressByBook.get(reward.book_id ?? "")?.max_location ?? 0);
            }
            const shown = target > 0 ? Math.min(current, target) : current;
            const fill = reward.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((shown / target) * 100) : 0;
            const unlocked = reward.status === "unlocked";
            const fillClass = fill < 40 ? "low" : fill < 75 ? "mid" : "";
            return (
              <div key={reward.id} className={`reward-card${unlocked ? " unlocked" : ""}`}>
                <p className="reward-card-title">{rewardDisplayName(reward.face_value, reward.reward_type)}</p>
                <p className="reward-card-status muted">
                  {criteriaLabel(reward.criteria_type, reward.pages, reward.title, reward.scope, reward.mode, reward.days)}
                </p>
                <p className={unlocked ? "unlocked" : "muted"} style={{ margin: "0 0 0.2rem", fontSize: "0.85rem" }}>
                  {unlocked
                    ? `Unlocked ${dayOfIn(timeZone, reward.unlocked_at)}${reward.used_at ? ` · Used ${dayOfIn(timeZone, reward.used_at)}` : ""}`
                    : reward.criteria_type === "finish_book"
                      ? goalProgressLabel("finish_book", current, target)
                      : `${shown} / ${target || "?"}`}
                </p>
                {!unlocked && target > 0 && (
                  <>
                    <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={fill} aria-label={rewardDisplayName(reward.face_value, reward.reward_type) + " progress"}>
                      <div className={`progress-fill ${fillClass}`} style={{ width: `${fill}%` }} />
                    </div>
                    {/* P587: a finish-the-book reward already shows its percent above the bar, so it is not repeated here. */}
                    {reward.criteria_type !== "finish_book" && (
                      <div style={{ display: "block", marginTop: "0.35rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                    )}
                  </>
                )}
                {waitingOnDailyLimit(reward, passingCheck.has(reward.id), paidToday) && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>{parentDailyLimitMessage(kid.display_name)}</p>
                )}
                {unlocked && reward.code && (
                  <p style={{ margin: "0.45rem 0 0" }}>
                    <CopyCode code={reward.code} />
                  </p>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="card">
        <h2>Books</h2>
        {shelfBooks.length === 0 ? (
          <p>No books yet.</p>
        ) : (
          shelfBooks.map((p) => {
            const pct = bookPercent(Number(p.max_location), Number(p.total_locations));
            const bookAssignments = assignments.filter((a) => a.book_id === p.book_id);
            let anyOverdue = false;
            let bookDone = bookAssignments.length > 0;
            for (const assignment of bookAssignments) {
              const max = Number(assignment.max_location);
              const total = Number(assignment.total_locations);
              const target = Number(assignment.pages ?? 0);
              const done =
                assignment.criteria_type === "finish_book"
                  ? total > 0 && max >= total - 1
                  : max >= target;
              if (!done) bookDone = false;
              if (!done && assignment.due_date && assignment.due_date < today) anyOverdue = true;
            }
            const bookStatus: "overdue" | "done" | "open" = anyOverdue
              ? "overdue"
              : bookDone
                ? "done"
                : "open";
            return (
              <div key={p.book_id} className="kid-block">
                <p className={bookStatus === "overdue" ? "overdue" : bookStatus === "done" ? "unlocked" : ""} style={{ fontWeight: 400, margin: "0 0 0.2rem" }}>
                  {p.title}
                </p>
                <p className="muted" style={{ margin: "0 0 0.25rem" }}>
                  {pct}%
                </p>
                {bookAssignments.length > 0 && (
                  <ul className="reward-list">
                    {bookAssignments.map((assignment, i) => {
                      const max = Number(assignment.max_location);
                      const total = Number(assignment.total_locations);
                      const target = Number(assignment.pages ?? 0);
                      const done =
                        assignment.criteria_type === "finish_book"
                          ? total > 0 && max >= total - 1
                          : max >= target;
                      const overdue = !done && !!assignment.due_date && assignment.due_date < today;
                      const due = dueLabel(assignment.due_date, today, done);
                      return (
                        <li
                          key={`${assignment.class_name}-${assignment.title}-${i}`}
                          className={done ? "unlocked" : overdue ? "overdue" : ""}
                        >
                          {assignment.class_name}
                          {due ? ` · ${due}` : ""}
                        </li>
                      );
                    })}
                  </ul>
                )}
                <div
                  className="progress-bar"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  aria-label="Book progress"
                >
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })
        )}
      </div>
    </main>
  );
}
