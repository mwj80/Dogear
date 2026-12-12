import Link from "next/link";
import { publicPageMetadata } from "@/lib/page-meta";

export const metadata = publicPageMetadata("/support", "Support");

export default function SupportPage() {
  return (
    <main>
      <header className="top">
        <Link href="/">Home</Link>
      </header>
      <h1>Support</h1>
      <div className="card">
        <p>Questions or a problem with an account? Email <a href="mailto:admin@litloot.net">admin@litloot.net</a>.</p>
      </div>
      <div className="card">
        <h2>How is reading counted?</h2>
        <p>Pages count while a book is open and the reader is on the screen. Flipping ahead faster than the reading time does not add pages. The highest page reached is what a &quot;reach page N&quot; reward uses.</p>
        <h2>How do rewards unlock?</h2>
        <p>A reward unlocks when the kid meets its goal. The cost comes from the family balance. If the balance is short, the reward waits until funds are added.</p>
        <h2>Who sees a gift card link?</h2>
        <p>Parents always see the link on the parent dashboard. A kid sees it only when the parent turns on &quot;see gift card links&quot; for that kid.</p>
        <h2>How do I add funds?</h2>
        <p>On Add Funds, enter a whole dollar amount within the range shown and pay by card through Stripe. The charge shows as “LitLoot balance.” New families have a limit on how much they can add during their first days. Your balance isn’t cash and can’t be transferred.</p>
        <h2>Why can&apos;t my new funds pay for a gift card yet?</h2>
        <p>Funds show in your balance right away, but gift cards are paid only from funds that have cleared. New families, and payments from a card you haven’t used before, may wait a while. A payment much larger than your usual one may get a quick check by LitLoot first.</p>
        <h2>Why does a gift card cost more than its value?</h2>
        <p>A gift-card reward includes a markup, which is shown next to each card when you create the reward. The cost is fixed when you save the reward. The markup can change for rewards created later.</p>
        <h2>Why is my kid&apos;s gift card on hold?</h2>
        <p>A gift card can wait for a quick check by LitLoot, for funds to clear, or for a daily or weekly gift card limit to reset. Your dashboard shows the reason, and the card is sent when the hold ends.</p>
        <h2>Why can&apos;t I set a small goal for a paid reward?</h2>
        <p>Paid rewards need a minimum reading goal. A kid can also have only a limited number of paid rewards waiting at once, and can unlock a limited number of paid rewards a day.</p>
        <h2>What if a gift card couldn&apos;t be created?</h2>
        <p>Press Retry on your dashboard, or Return to balance to cancel the card and put what you paid back in your balance. If it asks you to pick a card, choose one that costs what was already charged, then press Retry. If it still doesn&apos;t work, email <a href="mailto:admin@litloot.net">admin@litloot.net</a>.</p>
        <h2>Can I get unused balance back?</h2>
        <p>Yes. Email <a href="mailto:admin@litloot.net">admin@litloot.net</a> to ask for your unused balance back without deleting your account. We refund it by hand to the card you used to add funds. When you delete your account, any leftover balance is refunded to that card automatically. Refunds take 5–10 business days to show up.</p>
        <h2>What happens to gift cards when I delete my account?</h2>
        <p>Gift cards that were created but not redeemed are emailed to your account email before the account is deleted, so you can still use them. If a gift card is still being issued or on hold, wait until it is issued, then delete.</p>
        <h2>What if a gift card is lost or expired?</h2>
        <p>Email <a href="mailto:admin@litloot.net">admin@litloot.net</a>. We’ll try to help, but we can’t guarantee a replacement. Each gift card follows the terms of the company that issued it, such as Amazon or Visa.</p>
        <h2>Can I get a refund for a shop book?</h2>
        <p>No. Shop book purchases are final.</p>
        <h2>Why is my account paused?</h2>
        <p>An account is paused when a payment is charged back or flagged as fraud, or when a refund leaves the balance below zero. Rewards and gift cards are on hold while it is reviewed. If you have a problem with a charge, please email us before disputing it with your card issuer. If you think your account was paused by mistake, you can appeal by emailing <a href="mailto:admin@litloot.net">admin@litloot.net</a>.</p>
      </div>
    </main>
  );
}
