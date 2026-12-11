import Link from "next/link";

export const metadata = { title: "Terms" };

export default function TermsPage() {
  return (
    <main style={{ maxWidth: 640, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href="/">LitLoot</Link>
      </header>
      <h1>Terms of Use</h1>
      <p>Last updated: December 10, 2026</p>

      <h2>The service</h2>
      <p>
        LitLoot lets parents and teachers set reading goals and rewards for kids. Public-domain books are free. Other titles and balance loads are paid features.
      </p>

      <h2>Accounts</h2>
      <p>
        You are responsible for activity under your account. Parents manage kids in their household. Independent kid accounts are available at age 13+.
      </p>

      <h2>Payments and rewards</h2>
      <p>
        Balance loads are processed by Stripe. Gift-card rewards are fulfilled by Tremendous when criteria are met and the balance covers the cost (including any markup). Custom rewards are notes only and are not fulfilled by LitLoot.
      </p>

      <h2>Acceptable use</h2>
      <p>
        Do not misuse the service, attempt to access other households’ data, or use the app for anything unlawful.
      </p>

      <h2>Changes and termination</h2>
      <p>
        We may update these terms. You can delete your account at any time from Settings, then Delete account.
      </p>

      <h2>Contact</h2>
      <p>admin@litloot.net</p>
    </main>
  );
}
