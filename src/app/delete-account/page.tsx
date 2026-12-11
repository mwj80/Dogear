import Link from "next/link";
import { auth } from "@clerk/nextjs/server";

export const metadata = { title: "Delete account" };

export default async function DeleteAccountPage() {
  const { userId } = await auth();
  return (
    <main>
      <header className="top">
        <Link href="/">Home</Link>
      </header>
      <h1>Delete account</h1>
      <div className="card">
        <p>To delete your account, sign in as the parent and open Settings, then Delete account.</p>
        <p>Deleting an account removes the household, the kids, reading progress, and rewards. A record of payments and gift cards is kept for fraud prevention and accounting.</p>
        <p>A remaining pot balance is refunded on request. For help, or to have us delete it for you, email <a href="mailto:admin@litloot.net">admin@litloot.net</a> and we will confirm before anything is removed.</p>
        {userId && (
          <p>
            Signed in? You can also review the in-app delete page: <Link href="/parent/delete">Delete my account</Link>.
          </p>
        )}
        <p className="muted">This page does not delete anything.</p>
      </div>
    </main>
  );
}
