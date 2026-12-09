import Link from "next/link";
import { ParentHeader } from "@/app/parent/header";
import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { AmountForm } from "./amount-form";
import { hasStripe } from "@/lib/stripe";
import { PAYOUT_RULES, holdText } from "@/lib/payout-rules";
import { isHouseholdFrozen } from "@/lib/fraud";
import { FrozenNotice } from "@/app/parent/frozen-notice";
import { shownError } from "@/lib/form-error";

export const metadata = { title: "Add funds" };

function isTestMode() {
  return (process.env.STRIPE_SECRET_KEY || "").startsWith("sk_test_");
}

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

export default async function AddFundsPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; es?: string; canceled?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const error = params.error;
  // P208: the "you can add up to $X more" message is signed by LitLoot; a made-up amount in the link is ignored.
  const signedMessage = shownError(params.error, params.es);
  const canceled = params.canceled === "1";

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const available = Number(household.pot_available_cents ?? 0);
  const stripeReady = hasStripe();
  const frozen = await isHouseholdFrozen(household.household_id);

  return (
    <main className="narrow">
      <ParentHeader back />
      <h1>Add Funds</h1>
      {frozen && <FrozenNotice />}
      <p>Available balance: {money(available)}</p>
      {isTestMode() && (
        <div className="card" style={{ borderColor: "#f9a825", background: "#fff8e1" }}>
          <p>Test mode — payments will not charge a real card.</p>
        </div>
      )}

      {canceled && (
        <div className="card">
          <p>Payment canceled.</p>
        </div>
      )}
      {error === "amount" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>Enter a whole dollar amount from $1 to $500.</p>
        </div>
      )}
      {error === "cap" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>
            New families can add up to {`$${(PAYOUT_RULES.newFamilyFundingCapCents / 100).toFixed(0)}`} in their first {PAYOUT_RULES.fundingWindowDays} days.
          </p>
        </div>
      )}
      {signedMessage && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>{signedMessage}</p>
        </div>
      )}
      {error === "busy" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>You&apos;ve started a lot of checkouts in a short time. Please wait a while and try again.</p>
        </div>
      )}
      {error === "checkcheck" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>We couldn&apos;t check your earlier checkouts just now. Please try again in a few minutes.</p>
        </div>
      )}
      {error === "stripe_down" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>Payments could not be started just now. Please try again in a few minutes.</p>
        </div>
      )}
      {error === "stripe" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>Payments are not configured yet.</p>
        </div>
      )}

      <div className="card">
        {stripeReady && (
          <p className="muted">
            New funds are added to your balance right away.
            {PAYOUT_RULES.holdHoursNewFamily > 0 && (
              <>
                {" "}Gift cards are paid only from funds that have cleared: {holdText(PAYOUT_RULES.holdHoursNewFamily)} for new families; after the first week,{" "}
                {PAYOUT_RULES.holdHoursEstablished > 0 ? `${holdText(PAYOUT_RULES.holdHoursEstablished)} on a card you've used before` : "no wait on a card you've used before"}, and{" "}
                {holdText(PAYOUT_RULES.newCardHoldHours)} on a card this family hasn&apos;t used before.
              </>
            )}
          </p>
        )}
        {frozen ? null : stripeReady ? (
          <AmountForm />
        ) : (
          <p className="muted">Payments are not configured yet. Set STRIPE_SECRET_KEY to enable real checkout.</p>
        )}
      </div>
    </main>
  );
}
