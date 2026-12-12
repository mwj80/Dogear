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
        {/* P357: a screen-reader heading for the page; Clerk's own title is not an h1. */}
        <h1 style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>Sign in to LitLoot</h1>
        <SignIn />
      </main>
    </div>
  );
}
