import Link from "next/link";
import { UserButton } from "@clerk/nextjs";

export function ParentHeader({
  isTeacher = false,
  admin = false,
  back = false
}: {
  isTeacher?: boolean;
  admin?: boolean;
  back?: boolean;
}) {
  return (
    <header className="top">
      {back ? (
        <Link href="/parent">Back to parent</Link>
      ) : (
        <Link href="/">✨ LitLoot</Link>
      )}
      <span>
        <Link href="/parent/read">Read</Link>
        {isTeacher && <Link href="/teacher">Teacher</Link>}
        {admin && <Link href="/admin">Admin</Link>}
        <Link href="/parent">Dashboard</Link>
        <UserButton />
      </span>
    </header>
  );
}
