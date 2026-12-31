import { UserButton } from "@clerk/nextjs";
import { BackLink } from "@/app/back-link";

export const metadata = { title: "Email already in use", robots: { index: false } };

/**
 * P259: shown when someone signs in with an email address that is not verified and already belongs to
 * another LitLoot account. The accounts are never linked; this page only explains what to do.
 */
export default function EmailInUsePage() {
  return (
    <main className="center">
      <header className="top">
        <BackLink href="/" place="LitLoot" />
      </header>
      <div className="card" style={{ maxWidth: 480 }}>
        <h1>This email is already used</h1>
        <p>
          Another LitLoot account already uses this email address, and the email on this sign-in hasn&apos;t been
          verified. To keep accounts safe, we didn&apos;t connect them.
        </p>
        <ul>
          <li>If the other account is yours, sign out and sign in to it.</li>
          <li>Otherwise, sign out and sign up with a different email address.</li>
        </ul>
        <p className="muted">
          Need help? Email <a href="mailto:admin@litloot.net">admin@litloot.net</a>.
        </p>
        <p style={{ display: "flex", gap: "0.75rem", alignItems: "center" }}>
          <UserButton />
          <span className="muted">Open the menu to sign out.</span>
        </p>
      </div>
    </main>
  );
}
