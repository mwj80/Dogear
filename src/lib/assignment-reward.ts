// P591: a parent can start a reward from a school assignment. The link copies the assignment as it is now;
// the saved reward is independent, and later edits by the teacher do not change it.
import { parseRewardFormDefaults, type RewardFormValues } from "@/lib/reward-form-state";
import { MAX_GOAL_PAGES } from "@/lib/goal-pages";

type Params = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => Array.isArray(v) ? v[0] : v;

type Assignment = { book_id: string; criteria_type: string; pages: number | null };

export function assignmentRewardUrl(childId: string, assignment: Assignment) {
  const q = new URLSearchParams({
    from: "assignment",
    kid: childId,
    book: assignment.book_id ?? "",
    assignment_goal: assignment.criteria_type ?? ""
  });
  if (assignment.pages != null) q.set("pages", String(assignment.pages));
  return "/parent/reward/new?" + q.toString();
}

function rewardGoal(type: string | undefined): "finish" | "reach" | undefined {
  if (type === "finish_book" || type === "finish") return "finish";
  // A page assignment is done when the kid reaches that goal page (max_location >= pages).
  if (type === "total_pages" || type === "pages") return "reach";
  return undefined;
}

/** Defaults for a new reward. A goal the reward form can't use is left out; the kid and book are still filled in. */
export function assignmentRewardDefaults(p: Params, kids: { id: string }[]): Partial<RewardFormValues> {
  if (p.src === "new" || p.src === "edit" || one(p.from) !== "assignment") return {};
  const parsed = parseRewardFormDefaults({ kid: p.kid, book: p.book, pages: p.pages });
  if (!parsed.kid || !kids.some((kid) => kid.id === parsed.kid)) return {};
  const out: Partial<RewardFormValues> = { kid: parsed.kid, scope: "book" };
  if (parsed.book) out.book = parsed.book;
  const goal = rewardGoal(one(p.assignment_goal));
  if (goal === "finish") out.goal = "finish";
  if (goal === "reach" && parsed.pages && Number(parsed.pages) >= 1) {
    out.goal = "reach";
    out.pages = parsed.pages;
  } else if (goal === "reach") {
    // P592: teachers can assign up to 10,000 pages. Ask the parent to enter a goal a reward can use.
    const raw = String(one(p.pages) ?? "").trim();
    if (/^\d+$/.test(raw) && Number(raw) > MAX_GOAL_PAGES) {
      out.goal = "reach";
      out.pages = "";
    }
  }
  return out;
}
