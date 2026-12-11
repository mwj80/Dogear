import Link from "next/link";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { SignOutNow } from "./sign-out-now";

export const metadata = { title: "Account deleted", robots: { index: false } };
export const dynamic = "force-dynamic";

/** True only when Clerk answers 404 for this sign-in (its user was deleted). Any other answer is false. */
async function clerkUserIsGone(userId: string): Promise<boolean> {
  try {
    const client = await clerkClient();
    await client.users.getUser(userId);
    return false;
  } catch (e) {
    const err = e as { status?: number; errors?: { code?: string }[] };
    return err?.status === 404 || !!err?.errors?.some((x) => x?.code === "resource_not_found");
  }
}

/**
 * P331: where a deleted account lands (parent and teacher delete go here, and so does any signed-in request whose Clerk
 * user no longer exists). The browser can still hold the deleted account's sign-in for a minute or so; this page ends it
 * (only when Clerk confirms that user is gone, so a link to this page never signs out a live account) and says what happened.
 * Public page, reads and changes nothing in the database.
 */
export default async function AccountDeletedPage() {
  const { userId } = await auth();
  const stale = userId ? await clerkUserIsGone(userId) : false;
  return (
    <main className="center">
      <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
        <h1>Account deleted</h1>
        <p>This LitLoot account has been deleted, and you are signed out.</p>
        <p>
          <Link href="/">Back to LitLoot</Link>
        </p>
        {stale && <SignOutNow />}
      </div>
    </main>
  );
}
