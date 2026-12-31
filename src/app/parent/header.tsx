import Link from "next/link";
import { UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import { isLegacyDual } from "@/lib/teacher-access";
import { sql } from "@/lib/db";
import { BackLink } from "@/app/back-link";

export async function ParentHeader({
  isTeacher,
  admin = false,
  back = false
}: {
  isTeacher?: boolean;
  admin?: boolean;
  back?: boolean;
}) {
  let showTeacher = isTeacher ?? false;
  if (isTeacher === undefined) {
    const { userId } = await auth();
    if (userId) {
      const rows = await sql()`SELECT id FROM users WHERE clerk_user_id = ${userId} LIMIT 1`;
      const id = (rows[0] as { id?: string } | undefined)?.id;
      if (id) showTeacher = await isLegacyDual(id);
    }
  }

  return (
    <header className="top">
      {back ? (
        <BackLink href="/parent" place="parent" />
      ) : (
        <Link href="/">✨ LitLoot</Link>
      )}
      <span className="parent-nav">
        <Link href="/parent/read">Read</Link>
        {showTeacher && <Link href="/teacher">Teacher</Link>}
        {admin && <Link href="/admin">Admin</Link>}
        <Link href="/parent">Dashboard</Link>
        <Link href="/parent/kid/new">Kids</Link>
        {/* P576: Shop and Classes are in the header, so parents don't have to find the small dashboard links. */}
        <Link href="/parent/shop">Shop</Link>
        <Link href="/parent/classes">Classes</Link>
        <Link href="/parent/reward/new">Rewards</Link>
        <Link href="/parent/funds">Funds</Link>
        <Link href="/parent/settings">Settings</Link>
        <UserButton />
      </span>
    </header>
  );
}
