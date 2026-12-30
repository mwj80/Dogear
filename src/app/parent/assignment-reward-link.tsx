import Link from "next/link";
import { assignmentRewardUrl } from "@/lib/assignment-reward";

export function AssignmentRewardLink({ childId, assignment }: {
  childId: string;
  assignment: { title: string; book_id: string; criteria_type: string; pages: number | null };
}) {
  return (
    <Link
      href={assignmentRewardUrl(childId, assignment)}
      className="btn secondary btn-sm"
      aria-label={"Add a reward for " + assignment.title}
      style={{ minHeight: 44, minWidth: 44, maxWidth: "100%" }}
    >
      Add a reward
    </Link>
  );
}
