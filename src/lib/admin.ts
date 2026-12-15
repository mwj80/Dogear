import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { isClerkUserMissing } from "./clerk-identity";

// P174: fail closed. With ADMIN_EMAILS unset or empty, nobody is an admin (no default address).
function adminEmails() {
  const raw = process.env.ADMIN_EMAILS ?? "";
  return new Set(
    raw
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

export async function isAdmin(): Promise<boolean> {
  const { userId } = await auth();
  if (!userId) return false;

  // P331: a deleted account's leftover session (Clerk answers 404 for the user) is simply not an admin.
  let user: Awaited<ReturnType<typeof currentUser>> = null;
  try {
    user = await currentUser();
  } catch (e) {
    if (isClerkUserMissing(e)) return false;
    throw e;
  }
  const primary = user?.primaryEmailAddress;
  const email = primary?.emailAddress?.toLowerCase() ?? "";
  // The address must be verified. Someone who signs up with an admin address but never
  // proves they own it must not get admin.
  if (primary?.verification?.status !== "verified") return false;
  return adminEmails().has(email);
}

/**
 * Guard for admin-only server actions. P561 (LIT-107 #3): anyone who is not an admin (signed out, parent, teacher,
 * kid) is sent to the home page instead of getting an "Admin only" error page. Nothing past the guard runs either way.
 */
export async function requireAdmin() {
  const ok = await isAdmin();
  if (!ok) redirect("/");
}
