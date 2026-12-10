import Link from "next/link";
import { SignIn, SignedOut } from "@clerk/nextjs";
import { PurgeStoredBooks } from "../../clear-offline-books";

export const metadata = { title: "Sign in" };

export default function SignInPage() {
  return (
    <div className="auth-shell">
      <header className="top" style={{ margin: 0, borderRadius: 0 }}>
        <Link href="/">✨ LitLoot</Link>
      </header>
      <main className="center">
        {/* P262: nobody is signed in with Clerk here, so no parent's stored books belong on this browser. */}
        <SignedOut>
          <PurgeStoredBooks scope="parent" />
        </SignedOut>
        <SignIn />
      </main>
    </div>
  );
}
