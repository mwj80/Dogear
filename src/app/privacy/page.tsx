import Link from "next/link";
import { publicPageMetadata } from "@/lib/page-meta";
import { robloxPerksEnabled } from "@/lib/roblox-perks";

export const metadata = publicPageMetadata("/privacy", "Privacy");

export default function PrivacyPage() {
  return (
    <main style={{ maxWidth: 640, margin: "2rem auto", padding: "0 1rem", overflowX: "hidden" }}>
      <header className="top">
        <Link href="/">LitLoot</Link>
      </header>
      <h1>Privacy Policy</h1>
      <p style={{ color: "#333" }}>Last updated: December 11, 2026</p>

      <h2>What we collect</h2>
      <ul>
        <li>Account info: email address and optional display name (via Clerk).</li>
        <li>Household data: kids’ names, an optional age for each kid (3 to 17), daily reading goals, and permissions you set. A teen who signs up on their own enters their age (13 or older) at sign-up.</li>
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
        <li>Tremendous — gift-card fulfillment when a reward unlocks. It receives the parent’s name (as saved in Settings) and email address, and our order number. LitLoot does not send it any information about a child.</li>
        <li>Resend — transactional emails (reward unlocked, funds added).</li>
        <li>Vercel and Neon — hosting and database.</li>
      </ul>

      <h2>Kids</h2>
      <p>
        Independent kid accounts require age 13 or older. Younger children use the app only under a parent account. Parents control book-purchase permission and catalog access.
      </p>
      <p>
        A parent can enter an optional age for each kid. We use it only to decide which books show in the web shop: kids 13 and older can be allowed to search the full Project Gutenberg catalog, and only when a parent turns that on. Full catalog search is available on the web only, not in the iPhone app, and not for kids under 13. If no age is saved, we treat the kid as under 13. A parent can change or clear the age at any time on the Kids page, and clearing it also turns full catalog search off for that kid.
      </p>

      {robloxPerksEnabled() && (
        <>
          <h2>Roblox perks</h2>
          <p>
            A parent can choose to link a kid&apos;s Roblox account so the kid gets the pirate hat and bonus levels in the
            LitLoot game on Roblox. Only a parent can do this, from the parent account, and only after ticking a consent
            box; a kid cannot link an account. We look up the Roblox username the parent types with Roblox&apos;s public
            lookup and store the Roblox account number, the username, and when and by which parent account consent was
            given. We use them only to give the perks: we tell the LitLoot Roblox game that this Roblox account gets the
            perks, and nothing else about the kid (no name, books, reading or rewards). Unlinking, removing the kid or
            deleting the account deletes the link and removes the perks from the game.
          </p>
        </>
      )}
      <h2>Deletion</h2>
      <p>
        A parent can delete the account and associated data in the app from Settings, then Delete account. This removes the household, kids, progress, and rewards, and deletes the sign-in account at Clerk. A record of payments, refunds, disputes, and gift cards is kept for fraud prevention and accounting. A teacher can delete their account in the app from the Teacher page, then Delete account. This removes the teacher’s classes, join codes and assignments and deletes the sign-in account at Clerk. Students and their families are not deleted and keep their accounts and reading progress.
      </p>

      <h2>Contact</h2>
      <p>Questions: admin@litloot.net</p>
    </main>
  );
}
