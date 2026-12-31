import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { BackLink } from "@/app/back-link";

export function TeacherHeader({
  dual = false,
  back = false
}: {
  dual?: boolean;
  /** P595: teacher subpages go back to the teacher page. */
  back?: boolean;
}) {
  return (
    <header className="top">
      {back ? (
        <BackLink href="/teacher" place="teacher" />
      ) : dual ? (
        <BackLink href="/parent" place="parent" />
      ) : (
        <Link href="/teacher">Teacher</Link>
      )}
      <span className="top-end">
        <UserButton />
      </span>
    </header>
  );
}
