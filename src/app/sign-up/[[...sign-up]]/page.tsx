import Link from "next/link";
import { SignUp } from "@clerk/nextjs";

export const metadata = { title: "Sign up" };

export default function SignUpPage() {
  return (
    <div className="auth-shell">
      <header className="top" style={{ margin: 0, borderRadius: 0 }}>
        <Link href="/">✨ LitLoot</Link>
      </header>
      <main className="center">
        {/* P357: a screen-reader heading for the page; Clerk's own title is not an h1. */}
        {/* P588: Clerk's title is now an h1 too, so this hidden heading is hidden from screen readers as well and the heading is not announced twice. */}
        <h1 aria-hidden="true" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>Create your LitLoot account</h1>
        <SignUp />
      </main>
    </div>
  );
}
