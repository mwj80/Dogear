import Link from "next/link";
import { publicPageMetadata } from "@/lib/page-meta";

export const metadata = publicPageMetadata("/terms", "Terms");

export default function TermsPage() {
  return (
    <main style={{ maxWidth: 640, margin: "2rem auto", padding: "0 1rem" }}>
      <header className="top">
        <Link href="/">LitLoot</Link>
      </header>
      <h1>Terms of Use</h1>
      <p>Last updated: December 11, 2026</p>

      <h2>The service</h2>
      <p>
        LitLoot lets parents and teachers set reading goals and rewards for kids. Public-domain books are free. Other titles and balance loads are paid features.
      </p>

      <h2>Accounts</h2>
      <p>
        You are responsible for activity under your account. Parents manage kids in their household. Independent kid accounts are available at age 13+.
      </p>

      <h2>Payments, holds and refunds</h2>

      <h3>Adding funds and your balance</h3>
      <p>
        Parents add funds to their family balance by card through Stripe Checkout, in US dollars, within the range shown on the Add funds page. The charge appears on the card statement as “LitLoot balance.” New families have a limit on how much they can add during their first days. Adding funds is not available while an account is paused.
      </p>
      <p>
        Your balance is not cash, has no cash value outside LitLoot, and cannot be transferred to another person or account, except as these Terms say. Funds appear in your balance as soon as the payment completes, but they may need time to clear before they can pay for gift cards.
      </p>

      <h3>Reward cost and markup</h3>
      <p>
        A gift-card reward costs the family balance the card’s value plus a markup. The markup is shown next to each gift card when the reward is created, and the cost is fixed when the reward is saved. We may change the markup for rewards created later. Custom rewards are notes only. They cost nothing and are not fulfilled by LitLoot.
      </p>
      <p>
        Shop books can also be bought from the family balance. Shop book purchases are final.
      </p>

      <h3>Unlocking and issuing gift cards</h3>
      <p>
        A reward unlocks when the kid meets its goal and the balance covers its cost. If the balance is short, the gift card waits until funds are added. Paid rewards need a minimum reading goal. A kid can have a limited number of paid rewards waiting at once, and can unlock a limited number of paid rewards in a day.
      </p>
      <p>
        Gift cards are issued through Tremendous. An unlocked gift card can be held before it is issued, for example while it is reviewed by LitLoot, while funds clear, or while a daily or weekly gift card limit applies to the family or to LitLoot as a whole. A held gift card is issued when the hold ends or the review is approved.
      </p>
      <p>
        Limits, waiting periods and reviews help prevent fraud. They can change. The app shows the limits, waits and reasons that apply to you when they apply, for example on the Add funds page and on your dashboard.
      </p>
      <p>
        If LitLoot does not approve a gift card it reviewed, the card is canceled and what the family paid for it is returned to the family balance. If a gift card can never be issued, what the family paid for it is returned to the family balance.
      </p>

      <h3>Gift cards that cannot be created</h3>
      <p>
        If a gift card cannot be created, the parent dashboard offers Retry, which tries the order again under the same reviews, waits and limits, and Return to balance, which cancels the card and returns what the family paid for it to the family balance. If the reward unlocked without a gift card choice, the parent can choose a card that costs exactly what was already charged, and then retry. If no matching card is available, or a parent email is needed, the parent should email admin@litloot.net.
      </p>

      <h3>Gift card terms, and lost or expired cards</h3>
      <p>
        Each gift card is subject to the terms of its issuer (for example, Amazon, Visa or the game platform). LitLoot does not control those terms, including any expiration, fees or use restrictions the issuer applies. If a gift card is lost, stolen or expires, we will try to help, but we cannot guarantee a replacement.
      </p>

      <h3>Refunds of unused balance</h3>
      <p>
        You can ask for your unused balance to be refunded without deleting your account by emailing admin@litloot.net. We handle these requests by hand and refund the unused balance to the card used to add the funds. Refunds can take 5–10 business days to appear on your statement.
      </p>

      <h3>Deleting your account</h3>
      <p>
        When a parent deletes their account and the family balance is above zero, LitLoot first refunds the leftover balance to the card or cards used to add funds, starting with the most recent payment. The refund can take 5–10 business days to appear on the statement. If the whole balance cannot be refunded automatically, or an earlier refund is still processing, nothing is deleted, and the parent can email admin@litloot.net so we can refund the rest and finish the deletion.
      </p>
      <p>
        Before the account is deleted, any gift cards that were created but not yet redeemed are emailed, with their links or codes, to the account email. If that email cannot be sent, nothing is deleted. Gift cards that the parent has marked “Reward used” are not emailed. The account cannot be deleted while a gift card is still being issued, on hold or waiting for funds. Once those cards are issued, the account can be deleted.
      </p>
      <p>
        Deleting is final. A record of payments, refunds and gift cards is kept for fraud prevention and accounting.
      </p>
      <p>
        If a payment completes after the account it was meant for has been deleted, LitLoot refunds it to the card automatically.
      </p>

      <h3>Refunds, chargebacks and paused accounts</h3>
      <p>
        If you have a problem with a charge, please contact admin@litloot.net before disputing it with your card issuer. A refund or chargeback (a payment dispute) on a payment that added funds is taken out of the family balance. If Stripe sends an early fraud warning about a payment, LitLoot refunds that payment to the card. If a chargeback or refund leaves your balance below zero, LitLoot may recover the amount owed, for example from funds you add later.
      </p>
      <p>
        LitLoot pauses an account when a chargeback or early fraud warning is received for one of its payments, or when a refund takes its balance below zero because the money was already spent. Other LitLoot accounts that paid with the same card may be paused too. While an account is paused, no new rewards can be created, rewards do not unlock, gift cards are not issued, funds cannot be added, and the account cannot be deleted in the app. Gift cards that have not been issued, and issued cards that have not been redeemed, may be canceled, and what the family paid for a canceled card is returned to the balance. A paused account shows: “Your account is paused while a payment issue is reviewed. Rewards and gift cards are on hold. Contact admin@litloot.net.”
      </p>
      <p>
        An account cannot be deleted in the app while it is paused or while its balance is below zero. Email admin@litloot.net to settle it. If you believe your account was paused by mistake, you can appeal by emailing admin@litloot.net. If LitLoot wins a chargeback, the disputed amount can be returned to the balance.
      </p>

      <h3>Contact</h3>
      <p>
        Questions about payments, holds or refunds: admin@litloot.net.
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
