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
        <SignUp />
      </main>
    </div>
  );
}
