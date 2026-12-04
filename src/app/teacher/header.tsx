import Link from "next/link";
import { UserButton } from "@clerk/nextjs";

export function TeacherHeader({
  dual = false
}: {
  dual?: boolean;
}) {
  return (
    <header className="top">
      {dual ? (
        <Link href="/parent">Back to parent</Link>
      ) : (
        <Link href="/teacher">Teacher</Link>
      )}
      <span className="top-end">
        <UserButton />
      </span>
    </header>
  );
}
