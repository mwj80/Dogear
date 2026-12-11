import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";

/** P331: true when Clerk says this sign-in's user does not exist any more (404 / resource_not_found). */
export function isClerkUserMissing(e: unknown): boolean {
  const err = e as { status?: number; errors?: { code?: string }[] } | null;
  return err?.status === 404 || !!err?.errors?.some((x) => x?.code === "resource_not_found");
}

export async function clerkIdentity() {
  const { userId } = await auth();
  let user: Awaited<ReturnType<typeof currentUser>> = null;
  if (userId) {
    try {
      user = await currentUser();
    } catch (e) {
      // P331: the browser still holds the session of an account that was deleted (its session token stays valid for about
      // a minute), so Clerk answers 404 for the user. That used to throw on every page (a 500). Now it goes to a page that
      // says the account is deleted and ends the leftover sign-in. Any other Clerk error is thrown as before.
      if (isClerkUserMissing(e)) redirect("/account-deleted");
      throw e;
    }
  }
  const email =
    user?.primaryEmailAddress?.emailAddress ??
    (userId ? `${userId}@users.invalid` : "");
  const verified = user?.primaryEmailAddress?.verification?.status === "verified";
  return { clerkUserId: userId, email, verified };
}
