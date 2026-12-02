import { SignedIn, SignedOut, SignInButton, UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureUser } from "@/lib/ensure-user";
import { isLegacyDual } from "@/lib/teacher-access";

export const metadata = { title: { absolute: "LitLoot" } };

async function RoleLinks({ compact = false }: { compact?: boolean }) {
  const { userId } = await auth();
  if (!userId) return null;
  const { email, verified } = await clerkIdentity();
  const u = await ensureUser({ clerkUserId: userId, email, verified });
  const dual = await isLegacyDual(u.id);
  if (dual) {
    return (
      <>
        <Link href="/parent">{compact ? "Parent" : "Parent dashboard"}</Link>
        {" · "}
        <Link href="/teacher">{compact ? "Teacher" : "Teacher dashboard"}</Link>
      </>
    );
  }
  if (u.is_teacher) return <Link href="/teacher">{compact ? "Teacher" : "Teacher"}</Link>;
  if (u.is_parent) return <Link href="/parent">{compact ? "Parent" : "Parent"}</Link>;
  return <Link href="/role">Choose your role</Link>;
}

export default function HomePage() {
  return (
    <main>
      <header className="top">
        <div className="brand">
          <strong>✨ LitLoot</strong>
          <small>Read pages. Earn loot.</small>
        </div>
        <span>
          <Link href="/kid/sign-in">Kid sign in</Link>
          {" · "}
          <Link href="/kid/create">Create kid account</Link>
          <SignedOut>
            <SignInButton mode="redirect" forceRedirectUrl="/role">
              <button type="button" className="btn">
                Sign in
              </button>
            </SignInButton>
          </SignedOut>
          <SignedIn>
            <RoleLinks compact />
            <UserButton />
          </SignedIn>
        </span>
      </header>
      <h1>Reading rewards</h1>
      <p>
        Parent-funded reading rewards — kids read real books, unlock Robux, gift cards, and more.
      </p>
      <div className="card">
        <SignedOut>
          <p>Parents fund rewards. Teachers assign books. Kids read and earn.</p>
          <p>
            <Link href="/sign-up">Create account</Link>
            {" · "}
            <Link href="/sign-in">Sign in</Link>
            {" · "}
            <Link href="/kid/sign-in">Kid sign in</Link>
            {" · "}
            <Link href="/kid/create">Create kid account</Link>
          </p>
          <p>
            <Link href="/sign-in?redirect_url=/role">I'm a teacher</Link>
          </p>
        </SignedOut>
        <SignedIn>
          <p>You are signed in.</p>
          <p>
            <RoleLinks />
          </p>
        </SignedIn>
      </div>
    </main>
  );
}
