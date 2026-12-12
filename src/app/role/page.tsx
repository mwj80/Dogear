import { auth } from "@clerk/nextjs/server";
import { UserButton } from "@clerk/nextjs";
import { redirect } from "next/navigation";
import { ensureUser } from "@/lib/ensure-user";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isLegacyDual } from "@/lib/teacher-access";
import { setRole } from "./actions";

export const metadata = { title: "Choose role" };

export default async function RolePage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in?redirect_url=/role");
  const { email, verified } = await clerkIdentity();
  const u = await ensureUser({ clerkUserId: userId, email, verified });
  const dual = await isLegacyDual(u.id);
  const hasRole = u.is_parent || u.is_teacher || dual;
  // P163: accounts that already have a role go straight to their dashboard (same order as the home
  // page). P158 only changed the setRole action, but this page renders without calling it, so a
  // teacher or parent opening /role saw a message with no buttons. Legacy dual accounts stay here.
  if (!dual) {
    if (u.is_teacher) redirect("/teacher");
    if (u.is_parent) redirect("/parent");
  }

  return (
    <main>
      <header className="top">
        <div className="brand">
          <strong>✨ LitLoot</strong>
          <small>Choose your role</small>
        </div>
        {/* P118: the account menu (with Sign out) so a signed-in account with no role is not stuck here. */}
        <span className="top-end">
          <UserButton />
        </span>
      </header>
      <h1>How will you use LitLoot?</h1>
      {!hasRole ? (
        <>
          <div className="card">
            <form action={setRole}>
              <input type="hidden" name="role" value="parent" />
              <button type="submit" className="btn" style={{ marginRight: "0.5rem" }}>
                I&apos;m a parent
              </button>
            </form>
            <p className="muted">Fund rewards, manage kids, buy books.</p>
          </div>
          <div className="card">
            <form action={setRole}>
              <input type="hidden" name="role" value="teacher" />
              <button type="submit" className="btn" style={{ marginRight: "0.5rem" }}>
                I&apos;m a teacher
              </button>
            </form>
            <p className="muted">Create classes, give a join code, assign books.</p>
          </div>
        </>
      ) : dual ? (
        <p className="muted">This account currently has both a parent and a teacher role.</p>
      ) : (
        <p className="muted">
          This account is a {u.is_teacher ? "teacher" : "parent"}. The other role needs a different account.
        </p>
      )}
    </main>
  );
}
