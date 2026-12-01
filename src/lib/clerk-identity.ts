import { auth, currentUser } from "@clerk/nextjs/server";

export async function clerkIdentity() {
  const { userId } = await auth();
  const user = userId ? await currentUser() : null;
  const email =
    user?.primaryEmailAddress?.emailAddress ??
    (userId ? `${userId}@users.invalid` : "");
  const verified = user?.primaryEmailAddress?.verification?.status === "verified";
  return { clerkUserId: userId, email, verified };
}
