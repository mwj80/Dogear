import { SignedIn, SignedOut, SignInButton, UserButton } from "@clerk/nextjs";
import { auth } from "@clerk/nextjs/server";
import Link from "next/link";
import { redirect } from "next/navigation";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureUser } from "@/lib/ensure-user";
import { isLegacyDual } from "@/lib/teacher-access";
import { publicPageMetadata } from "@/lib/page-meta";

export const metadata = publicPageMetadata("/", { absolute: "LitLoot" });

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

export default async function HomePage() {
  const { userId } = await auth();
  if (userId) {
    const { email, verified } = await clerkIdentity();
    const u = await ensureUser({ clerkUserId: userId, email, verified });
    const dual = await isLegacyDual(u.id);
    if (!dual) {
      if (u.is_teacher) redirect("/teacher");
      if (u.is_parent) redirect("/parent");
      redirect("/role");
    }
  }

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
      <h1>Read pages. Earn loot.</h1>
      <p>Parents fund rewards. Kids read real books and earn loot.</p>
      <SignedOut>
        <div className="hero-actions">
          <Link className="btn btn-lg" href="/sign-up">I&apos;m a parent</Link>
          <Link className="btn btn-lg btn-secondary" href="/kid/sign-in">I&apos;m a kid</Link>
        </div>
        <p className="muted">
          <Link href="/kid/create">Teen without a family? Create a teen account</Link>
          {" · "}
          <Link href="/sign-up?redirect_url=/role">I&apos;m a teacher</Link>
        </p>
      </SignedOut>
      <SignedIn>
        <p>Open a dashboard.</p>
        <div className="hero-actions">
          <Link className="btn btn-lg" href="/parent">Parent dashboard</Link>
          <Link className="btn btn-lg btn-secondary" href="/teacher">Teacher dashboard</Link>
        </div>
      </SignedIn>
    </main>
  );
}
