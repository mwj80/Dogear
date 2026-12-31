import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { publicPageMetadata } from "@/lib/page-meta";
import { BackLink } from "@/app/back-link";

export const metadata = publicPageMetadata("/delete-account", "Delete account");

export default async function DeleteAccountPage({
  searchParams
}: {
  searchParams?: Promise<{ error?: string }>;
}) {
  const { userId } = await auth();
  const error = String((await searchParams)?.error ?? "");
  return (
    <main>
      <header className="top">
        <BackLink href="/" place="LitLoot" />
      </header>
      <h1>Delete account</h1>
      <div className="card">
        {error === "clerk" && (
          <p className="overdue" role="alert">Your teacher data was removed, but the sign-in account may still exist. Email <a href="mailto:admin@litloot.net">admin@litloot.net</a> and we will finish removing it.</p>
        )}
        <p>Parents: sign in and open Settings, then Delete account. Teachers: sign in, open the Teacher page, and choose Delete account at the bottom. Both are in the app, and you confirm by typing DELETE.</p>
        <p>Deleting a parent account removes the household, the kids, reading progress, and rewards. A record of payments, refunds, and loot is kept for fraud prevention and accounting. Deleting a teacher account removes the teacher’s classes, join codes and assignments; students and their families are not deleted and keep their reading progress.</p>
        <p>When a parent deletes the account in the app, any remaining balance is first refunded to the card used to add funds (refunds take 5–10 business days to show up), and any loot (digital gift cards) that was created but not redeemed yet is emailed to the account email so they can still be used. Loot that is still being issued must finish first. For help, or to have us delete it for you, email <a href="mailto:admin@litloot.net">admin@litloot.net</a> and we will confirm before anything is removed.</p>
        {userId && (
          <p>
            Signed in? Open the in-app delete page: <Link href="/parent/delete">Parent: delete my account</Link> or <Link href="/teacher/delete">Teacher: delete my account</Link>.
          </p>
        )}
        <p className="muted">This page does not delete anything.</p>
      </div>
    </main>
  );
}
