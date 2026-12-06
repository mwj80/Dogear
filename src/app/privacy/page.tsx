import Link from "next/link";

export const metadata = { title: "Privacy" };

export default function PrivacyPage() {
  return (
    <main style={{ maxWidth: 640, margin: "2rem auto", padding: "0 1rem", overflowX: "hidden" }}>
      <header className="top">
        <Link href="/">LitLoot</Link>
      </header>
      <h1>Privacy Policy</h1>
      <p style={{ color: "#333" }}>Last updated: November 28, 2026</p>

      <h2>What we collect</h2>
      <ul>
        <li>Account info: email address and optional display name (via Clerk).</li>
        <li>Household data: kids’ names, daily reading goals, and permissions you set.</li>
        <li>Reading progress: pages read, current position in each book, and assignment status.</li>
        <li>Rewards and payments: reward goals you create, balance loads via Stripe, and gift-card redemption links from Tremendous.</li>
        <li>Class membership: class codes entered to join a teacher’s class.</li>
      </ul>

      <h2>How we use it</h2>
      <p>
        We use this data to run the reading-rewards service: track progress, unlock rewards, process payments, and show assignments. We do not sell personal information.
      </p>

      <h2>Third parties</h2>
      <ul>
        <li>Clerk — authentication and account management.</li>
        <li>Stripe — payment processing for balance loads.</li>
        <li>Tremendous — gift-card fulfillment when a reward unlocks.</li>
        <li>Resend — transactional emails (reward unlocked, funds added).</li>
        <li>Vercel and Neon — hosting and database.</li>
      </ul>

      <h2>Kids</h2>
      <p>
        Independent kid accounts require age 13 or older. Younger children use the app only under a parent account. Parents control book-purchase permission and catalog access.
      </p>

      <h2>Deletion</h2>
      <p>
        You can delete your account and associated data from Family Administration. This removes the household, kids, progress, and rewards. A record of payments, refunds, disputes, and gift cards is kept for fraud prevention and accounting. Clerk account deletion can be requested separately by contacting us.
      </p>

      <h2>Contact</h2>
      <p>Questions: info@litloot.net</p>
    </main>
  );
}
