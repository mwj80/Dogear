import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { deleteAccount } from "./actions";

export default async function DeleteAccountPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  return (
    <main style={{ maxWidth: 480, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href="/parent/kid/new">Back to Family Administration</Link>
      </header>
      <h1>Delete account</h1>
      <p>
        This permanently removes your household, kids, reading progress, rewards, and balance records. It cannot be undone.
      </p>
      <form action={deleteAccount}>
        <button type="submit" className="btn" style={{ background: "#c62828" }}>
          Delete my account
        </button>
      </form>
    </main>
  );
}
