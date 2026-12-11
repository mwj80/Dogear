"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { isUuid } from "@/lib/ids";
import { fail } from "@/lib/form-error";
import { RETURN_MESSAGES, returnFailedCard } from "@/lib/return-failed-card";

/** P342: the parent's "Return to balance" on a gift card that couldn't be created (beside Retry on /parent). */
export async function returnReleaseToBalance(releaseId: string) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  if (!isUuid(releaseId)) fail("/parent", RETURN_MESSAGES.not_found);
  const result = await returnFailedCard(household.household_id, releaseId);
  revalidatePath("/parent");
  revalidatePath("/parent/delete");
  if (!result.ok) fail("/parent", RETURN_MESSAGES[result.reason]);
  // The amount shown comes from this family's own ledger row (see /parent), never from the URL.
  redirect(`/parent?returned=${releaseId}`);
}
