// P552: the Kids section of the parent dashboard, moved as-is from page.tsx.
import Link from "next/link";
import { AssignmentRewardLink } from "./assignment-reward-link";
import { parentDailyLimitMessage } from "@/lib/daily-unlock-wait";
import { countText, dailyGoalPages } from "@/lib/goal-pages";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { dueLabel } from "@/lib/due-label";
import { criteriaLabel, rewardDisplayName } from "@/lib/reward-text";
import { WEEKDAY, money, rewardStatusLabel, type DashKid, type DashReward, type DashProgress, type DashLogRow, type DashClassRow, type DashEnrolledClass } from "./dashboard-shared";

export function DashboardKids({ classes, days, dbError, dueToday, enrolledClasses, kids, log, progress, rewards, waitingOnLimit }: {
  classes: DashClassRow[];
  days: string[];
  dbError: string | null;
  dueToday: string;
  enrolledClasses: DashEnrolledClass[];
  kids: DashKid[];
  log: DashLogRow[];
  progress: DashProgress[];
  rewards: DashReward[];
  waitingOnLimit: Set<string>;
}) {
  return (
    <>
      {!dbError && (
        <>
          <div className="card dash-kids">
            <h2>Kids</h2>
            {log.length > 0 && (
              <p className="muted" style={{ margin: "0 0 0.6rem" }}>
                Family this week: {countText(log.reduce((n, l) => n + Number(l.pages), 0), "page")}
              </p>
            )}
            {kids.length > 1 && classes.length > 0 && !classes.some((c) => {
              const max = Number(c.max_location);
              const total = Number(c.total_locations);
              const target = Number(c.pages ?? 0);
              const done = c.criteria_type === "finish_book" ? total > 0 && max >= total - 1 : max >= target;
              return !done && c.due_date && c.due_date < dueToday;
            }) && (
              <p className="unlocked" style={{ margin: "0 0 0.6rem" }}>Nothing overdue.</p>
            )}
            {kids.length > 0 && (
              kids.map((kid) => {
                const kidProgress = progress.filter((p) => p.child_id === kid.id);
                const kidRewards = rewards.filter((r) => r.child_id === kid.id);
                const kidLog = log.filter((l) => l.child_id === kid.id);
                const kidClasses = classes.filter((c) => c.child_id === kid.id);
                // P440: classes this kid is in that have no assignments yet.
                const emptyKidClasses = enrolledClasses.filter(
                  (e) => e.child_id === kid.id && !kidClasses.some((c) => c.class_id === e.class_id)
                );
                const today = days[days.length - 1];
                const goal = dailyGoalPages(kid.daily_goal_pages);
                const todayPages = kidLog
                  .filter((l) => l.day === today)
                  .reduce((n, l) => n + Number(l.pages), 0);
                const dueByDay = new Map<string, "overdue" | "done" | "open">();
                let overdueCount = 0;
                let allDone = kidClasses.length > 0;
                for (const item of kidClasses) {
                  const max = Number(item.max_location);
                  const total = Number(item.total_locations);
                  const target = Number(item.pages ?? 0);
                  const done =
                    item.criteria_type === "finish_book"
                      ? total > 0 && max >= total - 1
                      : max >= target;
                  if (!done) allDone = false;
                  if (!done && item.due_date && item.due_date < dueToday) overdueCount += 1;
                  if (!item.due_date) continue;
                  const status: "overdue" | "done" | "open" = done
                    ? "done"
                    : item.due_date < dueToday
                      ? "overdue"
                      : "open";
                  const existing = dueByDay.get(item.due_date);
                  const next =
                    existing === "overdue" || status === "overdue"
                      ? "overdue"
                      : existing === "done" && status === "done"
                        ? "done"
                        : status === "done" && !existing
                          ? "done"
                          : "open";
                  dueByDay.set(item.due_date, next);
                }
                const kidStatus: "overdue" | "done" | "open" = overdueCount > 0
                  ? "overdue"
                  : allDone
                    ? "done"
                    : "open";
                const todayMet = todayPages >= goal;
                const pendingAssignments = kidClasses.filter((item) => {
                  const max = Number(item.max_location);
                  const total = Number(item.total_locations);
                  const target = Number(item.pages ?? 0);
                  const done =
                    item.criteria_type === "finish_book"
                      ? total > 0 && max >= total - 1
                      : max >= target;
                  return !done;
                }).length;
                const pendingRewards = kidRewards.filter((r) => r.status === "active").length;
                return (
                  <div key={kid.id} className="kid-block">
                    <p style={{ display: "flex", alignItems: "baseline", gap: "1rem", flexWrap: "wrap" }}>
                      <span className="kid-name">
                        {kid.display_name}
                      </span>
                      <span className={kidStatus === "overdue" ? "overdue" : kidStatus === "done" ? "unlocked" : "muted"}>
                        {kidStatus === "overdue" ? countText(overdueCount, "overdue assignment") : kidStatus === "done" ? "Caught up" : "In progress"}
                      </span>
                      <Link href={`/parent/kid/${kid.id}`}>See details</Link>
                      <Link href={`/kid/${kid.id}`} className="muted">See kid view</Link>
                    </p>
                    <p className={todayMet ? "kid-meta unlocked" : "kid-meta muted"}>Today: {countText(todayPages, "page")} · goal {goal}</p>
                    <div className="progress-bar" style={{ margin: "0.3rem 0 0.5rem" }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((todayPages / Math.max(goal, 1)) * 100))} aria-label={kid.display_name + " today"}>
                      <div className={"progress-fill" + (todayPages >= goal ? "" : todayPages > 0 ? " mid" : " low")} style={{ width: Math.min(100, Math.round((todayPages / Math.max(goal, 1)) * 100)) + "%" }} />
                    </div>
                    <p className="kid-meta muted">This week: {countText(kidLog.reduce((n, l) => n + Number(l.pages), 0), "page")}</p>
                    <p className="kid-meta" style={{ margin: "0.2rem 0" }}>
                      {pendingAssignments} pending assignment{pendingAssignments === 1 ? "" : "s"}
                      {overdueCount > 0 ? <span className="overdue">, {overdueCount} overdue</span> : null}
                      {"; "}
                      {pendingRewards} waiting reward{pendingRewards === 1 ? "" : "s"}
                    </p>
                    {overdueCount === 0 && kidClasses.length > 0 && (
                      <p className="unlocked" style={{ margin: "0.25rem 0" }}>Nothing overdue.</p>
                    )}
                    <details style={{ marginTop: "0.5rem" }}>
                      <summary style={{ cursor: "pointer", color: "var(--accent)", minHeight: "44px", display: "inline-flex", alignItems: "center" }}>Details</summary>
                    {kidClasses.length > 0 && (
                      <>
                        <p className="section-head">Classes</p>
                        {/* P364: one group per class id (same-named classes stay separate). */}
                        {[...new Set(kidClasses.map((item) => item.class_id))].map((classId) => {
                          const classItems = kidClasses.filter((item) => item.class_id === classId);
                          const className = classItems[0]?.class_name ?? "";
                          let classOverdue = 0;
                          let classDone = classItems.length > 0;
                          for (const item of classItems) {
                            const max = Number(item.max_location);
                            const total = Number(item.total_locations);
                            const target = Number(item.pages ?? 0);
                            const done =
                              item.criteria_type === "finish_book"
                                ? total > 0 && max >= total - 1
                                : max >= target;
                            if (!done) classDone = false;
                            if (!done && item.due_date && item.due_date < dueToday) classOverdue += 1;
                          }
                          const classStatus: "overdue" | "done" | "open" =
                            classOverdue > 0 ? "overdue" : classDone ? "done" : "open";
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
                                {classItems.map((item, i) => {
                                  const max = Number(item.max_location);
                                  const total = Number(item.total_locations);
                                  const target = Number(item.pages ?? 0);
                                  const done =
                                    item.criteria_type === "finish_book"
                                      ? total > 0 && max >= total - 1
                                      : max >= target;
                                  const overdue = !done && !!item.due_date && item.due_date < dueToday;
                                  const shown = goalProgressLabel(item.criteria_type, max, item.criteria_type === "finish_book" ? total : target);
                                  const due = dueLabel(item.due_date, dueToday, done);
                                  const fill = item.criteria_type === "finish_book"
                                    ? bookPercent(max, total)
                                    : target > 0 ? Math.round((Math.min(max, target) / target) * 100) : 0;
                                  return (
                                    <li
                                      key={`${item.class_name}-${item.title}-${i}`}
                                      className={done ? "unlocked" : overdue ? "overdue" : ""}
                                      style={{ marginBottom: "0.5rem" }}
                                    >
                                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "0.5rem 1rem" }}>
                                        <span style={{ flex: "1 1 16rem", overflowWrap: "anywhere" }}>{item.title} · {item.book_title}{due ? ` · ${due}` : ""}</span>
                                        <AssignmentRewardLink childId={kid.id} assignment={item} childName={kid.display_name} />
                                      </div>
                                      <div style={{ fontSize: "0.85rem", marginTop: "0.15rem" }}>
                                        {done ? "done" : shown}
                                      </div>
                                      {!done && (item.criteria_type === "finish_book" ? total > 0 : target > 0) && (
                                        <div
                                          className="progress-bar"
                                          style={{ marginTop: "0.25rem" }}
                                          role="progressbar"
                                          aria-valuemin={0}
                                          aria-valuemax={100}
                                          aria-valuenow={fill}
                                          aria-label="Assignment progress"
                                        >
                                          <div className="progress-fill" style={{ width: `${fill}%` }} />
                                        </div>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          );
                        })}
                      </>
                    )}
                    {kidClasses.length === 0 && emptyKidClasses.length > 0 && (
                      <p className="section-head">Classes</p>
                    )}
                    {emptyKidClasses.length > 0 && (
                      <ul className="reward-list">
                        {emptyKidClasses.map((c) => (
                          <li key={c.class_id}>
                            {c.class_name} <span className="muted">· no assignments yet</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {kidRewards.length > 0 && (
                      <>
                        <p className="section-head">Rewards</p>
                        <ul className="reward-list">
                          {kidRewards.map((reward) => (
                            <li
                              key={reward.id}
                              className={reward.status === "unlocked" ? "unlocked" : ""}
                              style={{ marginBottom: "0.4rem" }}
                            >
                              <div>{rewardDisplayName(reward.face_value, reward.reward_type)}</div>
                              <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                                {criteriaLabel(
                                  reward.criteria_type,
                                  reward.pages,
                                  reward.title,
                                  reward.scope,
                                  reward.mode,
                                  reward.days
                                )} · {rewardStatusLabel(reward.status)}
                                {Number(reward.shortfall_cents) > 0
                                  ? ` (short ${money(Number(reward.shortfall_cents))})`
                                  : ""}
                              </div>
                              {waitingOnLimit.has(reward.id) && (
                                <div className="muted" style={{ fontSize: "0.85rem" }}>{parentDailyLimitMessage(kid.display_name)}</div>
                              )}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <div className="week">
                      {days.map((day) => {
                        const pages = kidLog
                          .filter((l) => l.day === day)
                          .reduce((n, l) => n + Number(l.pages), 0);
                        const met = pages >= goal;
                        const isToday = day === dueToday;
                        const label = WEEKDAY[new Date(day + "T12:00:00").getDay()];
                        return (
                          <div key={day} className={`day${met ? " on" : ""}${isToday ? " today" : ""}`}>
                            <div className="dot">{pages || ""}</div>
                            <span>{label}</span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="legend">
                      <span><span className="swatch met"></span> goal met</span>
                      <span><span className="swatch overdue">•</span> overdue</span>
                      <span><span className="swatch unlocked">•</span> finished</span>
                      <span><span className="swatch">•</span> open</span>
                    </div>
                    {kidProgress.length === 0 ? (
                      <p className="muted">No reading yet.</p>
                    ) : (
                      <>
                        <p className="section-head">Books</p>
                        <ul className="reward-list">
                          {kidProgress.map((p) => {
                            const pct = bookPercent(Number(p.max_location), Number(p.total_locations));
                            const bookAssignments = kidClasses.filter((a) => a.book_id === p.book_id);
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
                              if (!done && assignment.due_date && assignment.due_date < dueToday) anyOverdue = true;
                            }
                            const bookStatus: "overdue" | "done" | "open" = anyOverdue
                              ? "overdue"
                              : bookDone
                                ? "done"
                                : "open";
                            return (
                              <li
                                key={p.book_id}
                                className={bookStatus === "overdue" ? "overdue" : bookStatus === "done" ? "unlocked" : ""}
                              >
                                {p.title} — {pct}%
                              </li>
                            );
                          })}
                        </ul>
                      </>
                    )}
                    </details>
                  </div>
                );
              })
            )}

          </div>



        </>
      )}
    </>
  );
}
