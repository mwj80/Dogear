import { auth, clerkClient } from "@clerk/nextjs/server";
import { SignOutNow } from "./sign-out-now";
import { BackLink } from "@/app/back-link";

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
/** P333: the refunded amount from the delete redirect (?refunded=<cents>). Display text only: whole cents from 1 to
 *  $10,000; anything else shows the page exactly as before. */
function refundedCentsFromParam(v: string | string[] | undefined): number {
  const s = Array.isArray(v) ? v[0] : v;
  if (typeof s !== "string" || !/^\d{1,7}$/.test(s)) return 0;
  const n = Number(s);
  return n >= 1 && n <= 1_000_000 ? n : 0;
}

export default async function AccountDeletedPage(props: {
  searchParams?: Promise<{ refunded?: string | string[] }>;
}) {
  const searchParams = props?.searchParams;
  const { userId } = await auth();
  const stale = userId ? await clerkUserIsGone(userId) : false;
  const refunded = refundedCentsFromParam((await searchParams)?.refunded);
  return (
    <main className="center">
      <header className="top">
        <BackLink href="/" place="LitLoot" />
      </header>
      <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
        <h1>Account deleted</h1>
        <p>This LitLoot account has been deleted, and you are signed out.</p>
        {refunded > 0 && (
          <p data-account-deleted-refund="">
            Your leftover balance of ${(refunded / 100).toFixed(2)} is being refunded to your card. It can take 5–10 business days to appear.
          </p>
        )}
        {stale && <SignOutNow />}
      </div>
    </main>
  );
}
