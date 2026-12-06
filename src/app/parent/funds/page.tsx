import Link from "next/link";
import { ParentHeader } from "@/app/parent/header";
import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { AmountForm } from "./amount-form";
import { hasStripe } from "@/lib/stripe";
import { PAYOUT_RULES, holdText } from "@/lib/payout-rules";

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
  searchParams: Promise<{ error?: string; canceled?: string; left?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const error = params.error;
  const canceled = params.canceled === "1";

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const available = Number(household.pot_available_cents ?? 0);
  const stripeReady = hasStripe();

  return (
    <main className="narrow">
      <ParentHeader back />
      <h1>Add Funds</h1>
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
            {" "}You can add up to {`$${(Math.max(0, Number(params.left ?? 0)) / 100).toFixed(0)}`} more right now.
          </p>
        </div>
      )}
      {error === "frozen" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p>Adding funds is paused on this account while a payment issue is reviewed. Contact support at info@litloot.net.</p>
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
                {" "}Gift cards are sent once new funds clear: {holdText(PAYOUT_RULES.holdHoursNewFamily)} for new families
                {PAYOUT_RULES.holdHoursEstablished > 0 ? `, ${holdText(PAYOUT_RULES.holdHoursEstablished)} after that` : ", no wait after that"}.
              </>
            )}
          </p>
        )}
        {stripeReady ? (
          <AmountForm />
        ) : (
          <p className="muted">Payments are not configured yet. Set STRIPE_SECRET_KEY to enable real checkout.</p>
        )}
      </div>
    </main>
  );
}
