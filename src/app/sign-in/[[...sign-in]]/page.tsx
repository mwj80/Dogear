import Link from "next/link";
import { SignIn } from "@clerk/nextjs";

export const metadata = { title: "Sign in" };

export default function SignInPage() {
  return (
    <div className="auth-shell">
      <header className="top" style={{ margin: 0, borderRadius: 0 }}>
        <Link href="/">✨ LitLoot</Link>
      </header>
      <main className="center">
        <SignIn />
      </main>
    </div>
  );
}
