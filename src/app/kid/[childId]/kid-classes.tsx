// P553: the Classes sections of Kid Home, moved as-is from page.tsx.
import Link from "next/link";
import { countText } from "@/lib/goal-pages";
// P456 (Matt, Dec 14): book prices under $1 read as cents (50¢), like the shop.
import { SHOP_BOOK_PRICE_CENTS, centsText } from "@/lib/book-pricing";
import { isNinePlusSafe } from "@/lib/nine-plus";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { dueLabel } from "@/lib/due-label";
import type { KidAssignmentRow, KidRow, KidClassStatus } from "./kid-home-types";

/**
 * P557 (Matt, Dec 15, card t489s4034): a book stored at $0 (every curated classic and imported Gutenberg book) gets the
 * standard shop price link when the existing shop could actually sell it to this kid. Same checks as addOrBuyBook: a
 * family to buy for, not DRM or unavailable, curated classics only in the iPhone app or under 13, and an imported book
 * only with full catalog search on. Otherwise the kid still sees "ask a parent".
 */
function shopCanSell(a: KidAssignmentRow, kid: KidRow, shopFiltered: boolean): boolean {
  if (!kid.can_self_purchase || !kid.household_id) return false;
  if (a.drm_required || a.license_status !== "available") return false;
  if (shopFiltered) return isNinePlusSafe({ slug: a.slug });
  if (String(a.slug ?? "").startsWith("gutenberg-")) return kid.can_browse_adult;
  return true;
}

export function KidClasses({ assignments, classIds, classStatuses, emptyClasses, familyFreeBooksLeft, kid, shopFiltered, today }: {
  assignments: KidAssignmentRow[];
  classIds: string[];
  classStatuses: KidClassStatus[];
  emptyClasses: { class_id: string; class_name: string }[];
  familyFreeBooksLeft: boolean;
  kid: KidRow;
  shopFiltered: boolean;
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
                    const buyCents = Number(assignment.price_cents) > 0
                      ? Number(assignment.price_cents)
                      : shopCanSell(assignment, kid, shopFiltered) ? SHOP_BOOK_PRICE_CENTS : 0;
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
                          buyCents > 0 && kid.can_self_purchase ? (
                            <>
                              {" · "}
                              <Link href={`/kid/${kid.id}/shop?q=${encodeURIComponent(assignment.book_title)}`}>
                                Get this book ({familyFreeBooksLeft ? "free" : centsText(buyCents)})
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
