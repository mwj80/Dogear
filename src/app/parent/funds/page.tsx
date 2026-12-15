import { ParentHeader } from "@/app/parent/header";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { AmountForm } from "./amount-form";
import { paymentsReady } from "@/lib/config-safety";
import { PAYOUT_RULES, holdText } from "@/lib/payout-rules";
import { isHouseholdFrozen } from "@/lib/fraud";
import { FrozenNotice } from "@/app/parent/frozen-notice";
import { shownError } from "@/lib/form-error";
import { recentActivity, type ActivityRow } from "@/lib/recent-activity";
import { moneyText } from "@/lib/book-pricing";

export const metadata = { title: "Add funds" };

function isTestMode() {
  return (process.env.STRIPE_SECRET_KEY || "").startsWith("sk_test_");
}

function money(cents: number) {
  return moneyText(cents);
}

function activityDate(iso: string) {
  return `${new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} ET`;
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
  const stripeReady = paymentsReady();
  const frozen = await isHouseholdFrozen(household.household_id);
  // P240: read-only list of this family's own ledger rows (household from the signed-in parent only).
  let activity: ActivityRow[] | null = null;
  try {
    activity = await recentActivity(household.household_id, 25);
  } catch (err) {
    console.error("recent activity failed", err instanceof Error ? err.message : err);
  }

  return (
    <main className="narrow">
      <ParentHeader back />
      <h1>Add funds</h1>
      {frozen && <FrozenNotice />}
      <p>Available balance: {money(available)}</p>
      {isTestMode() && (
        <div className="card" style={{ borderColor: "#f9a825", background: "#fff8e1" }}>
          <p>Test mode — payments will not charge a real card.</p>
        </div>
      )}

      {canceled && (
        <div className="card">
          <p role="status">Payment canceled.</p>
        </div>
      )}
      {error === "amount" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">Enter a whole dollar amount from $1 to $500.</p>
        </div>
      )}
      {error === "cap" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">
            New families can add up to {`$${(PAYOUT_RULES.newFamilyFundingCapCents / 100).toFixed(0)}`} in their first {PAYOUT_RULES.fundingWindowDays} days.
          </p>
        </div>
      )}
      {signedMessage && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">{signedMessage}</p>
        </div>
      )}
      {error === "busy" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">You&apos;ve started a lot of checkouts in a short time. Please wait a while and try again.</p>
        </div>
      )}
      {error === "checkcheck" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">We couldn&apos;t check your earlier checkouts just now. Please try again in a few minutes.</p>
        </div>
      )}
      {error === "stripe_down" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">Payments could not be started just now. Please try again in a few minutes.</p>
        </div>
      )}
      {error === "stripe" && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">Adding funds is temporarily unavailable. Please try again later.</p>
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
          <p className="muted">Adding funds is temporarily unavailable. Please try again later.</p>
        )}
      </div>

      <div className="card">
        <h2>Recent activity</h2>
        {activity === null ? (
          <p className="muted">Recent activity could not be loaded just now.</p>
        ) : activity.length === 0 ? (
          <p className="muted">No activity yet. Funds you add, books you buy and rewards your kids unlock will show here.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {activity.map((row, i) => (
              <li
                key={i}
                style={{ display: "flex", justifyContent: "space-between", gap: "0.75rem", padding: "0.5rem 0", borderTop: i ? "1px solid var(--line)" : "none" }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ overflowWrap: "anywhere" }}>{row.label}</div>
                  <div className="muted">
                    {activityDate(row.at)}
                    {row.pendingUntil && <> · pending: clears for gift cards {activityDate(row.pendingUntil)}</>}
                  </div>
                </div>
                <div style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
                  {row.sign === "+" ? "+" : row.sign === "-" ? "\u2212" : ""}
                  {money(row.cents)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
