// P553: the Classes sections of Kid Home, moved as-is from page.tsx.
import Link from "next/link";
import { countText } from "@/lib/goal-pages";
// P456 (Matt, Dec 14): book prices under $1 read as cents (50¢), like the shop.
import { centsText } from "@/lib/book-pricing";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { dueLabel } from "@/lib/due-label";
import type { KidAssignmentRow, KidRow, KidClassStatus } from "./kid-home-types";

export function KidClasses({ assignments, classIds, classStatuses, emptyClasses, kid, today }: {
  assignments: KidAssignmentRow[];
  classIds: string[];
  classStatuses: KidClassStatus[];
  emptyClasses: { class_id: string; class_name: string }[];
  kid: KidRow;
  today: string;
}) {
  return (
    <>
      {emptyClasses.length > 0 && (
        <div className="card">
          <h2>{assignments.length > 0 ? "Other classes" : "Classes"}</h2>
          <ul className="reward-list">
            {emptyClasses.map((c) => (
              <li key={c.class_id}>
                {c.class_name} <span className="muted">· no assignments yet</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {assignments.length > 0 && (
        <div className="card">
          <h2>Classes</h2>
          {classIds.map((classId) => {
            const classItems = assignments.filter((a) => a.class_id === classId);
            const className = classItems[0]?.class_name ?? "";
            const summary = classStatuses.find((k) => k.id === classId);
            const classOverdue = summary?.overdue ?? 0;
            return (
              <div key={classId}>
                <p className="group-head">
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
                    const goalText =
                      assignment.criteria_type === "finish_book"
                        ? `Finish ${assignment.book_title}`
                        : `Read ${countText(target, "page")} in ${assignment.book_title}`;
                    const due = dueLabel(assignment.due_date, today, done);
                    const fill = assignment.criteria_type === "finish_book"
                      ? bookPercent(max, total)
                      : target > 0 ? Math.round((Math.min(max, target) / target) * 100) : 0;
                    return (
                      <li key={`${assignment.slug}-${assignment.title}-${i}`}>
                        {assignment.owned ? (
                          <Link href={`/kid/${kid.id}/book/${assignment.slug}`}>{assignment.title}</Link>
                        ) : (
                          <span>{assignment.title}</span>
                        )}
                        {" · "}
                        {goalText}
                        {!assignment.owned && (
                          Number(assignment.price_cents) > 0 && kid.can_self_purchase ? (
                            <>
                              {" · "}
                              <Link href={`/kid/${kid.id}/shop?q=${encodeURIComponent(assignment.book_title)}`}>
                                Get this book ({centsText(Number(assignment.price_cents))})
                              </Link>
                            </>
                          ) : (
                            <span className="muted">
                              {" · Not on your reader — ask a parent to add this book."}
                              {/* P422 (Matt, Dec 13): a teen with no linked parent is pointed to the Link to a parent card above. */}
                              {!kid.household_id && " No parent linked yet? Tap “Link to a parent” above first."}
                            </span>
                          )
                        )}
                        {due ? ` · ${due}` : ""}
                        {" — "}
                        <span className={done ? "unlocked" : overdue ? "overdue" : ""}>
                          {done ? "done" : shown}
                        </span>
                        {!done && (assignment.criteria_type === "finish_book" ? total > 0 : target > 0) && (
                          <>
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
                            <div style={{ display: "block", marginTop: "0.35rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
