// P554: shared by the parent server action files. This file is NOT "use server", so nothing here is callable from a
// form; it is only imported by actions.ts, reward-changes.ts and family-settings.ts.
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";

export async function householdOfUser() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { email, verified } = await clerkIdentity();
  return ensureHousehold({ clerkUserId: userId, email, verified });
}
