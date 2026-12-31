import { TabTitle } from "@/app/tab-title";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { stripe } from "@/lib/stripe";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { creditStripeSession } from "@/lib/credit-stripe";
import { ensureSchema } from "@/lib/ensure-schema";
import { claimAttempts } from "@/lib/rate-limit";
import { BackLink } from "@/app/back-link";

const CHECKOUT_SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9]{10,200}$/;
const SUCCESS_LOOKUPS_PER_HOUR = 30;

function NotCompleted() {
  return (
    <main>
      <TabTitle title="Payment not completed" />
      <header className="top">
        <BackLink href="/parent/funds" place="Add funds" />
      </header>
      <h1>Payment not completed</h1>
    </main>
  );
}

export default async function FundsSuccessPage({
  searchParams
}: {
  searchParams: Promise<{ session_id?: string | string[] }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const sessionId = params.session_id;
  if (!sessionId) redirect("/parent/funds");
  // P212: a Checkout session id is `cs_test_` or `cs_live_` plus letters and digits. Anything else (or a
  // list of ids, which Next gives for a repeated ?session_id=) is not looked up at Stripe.
  if (typeof sessionId !== "string" || !CHECKOUT_SESSION_ID.test(sessionId)) {
    return <NotCompleted />;
  }

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();

  // P212: each page view is one Stripe API call, so they are limited per family (a normal visit is one or two),
  // and a session Stripe does not know gives the same "not completed" page instead of an error page.
  const limit = await claimAttempts([{ key: `fundsuccess:${household.household_id}`, max: SUCCESS_LOOKUPS_PER_HOUR, windowSeconds: 3600 }]);
  if (limit.over) return <NotCompleted />;
  let session: Awaited<ReturnType<ReturnType<typeof stripe>["checkout"]["sessions"]["retrieve"]>>;
  try {
    session = await stripe().checkout.sessions.retrieve(sessionId);
  } catch (err) {
    console.error("funds success: session lookup failed", err instanceof Error ? err.message : err);
    return <NotCompleted />;
  }
  if (session.payment_status !== "paid") {
    return <NotCompleted />;
  }

  const hid = session.metadata?.household_id;
  if (!session.amount_total || hid !== household.household_id) {
    return (
      <main>
        <TabTitle title="Could not apply funds" />
        <header className="top">
          <BackLink href="/parent/funds" place="Add funds" />
        </header>
        <h1>Could not apply funds</h1>
      </main>
    );
  }

  await creditStripeSession({
    id: session.id,
    amount_total: session.amount_total,
    currency: session.currency,
    payment_status: session.payment_status,
    metadata: { household_id: hid }
  });

  // P207: the dashboard looks the amount up from this session id (this family's recorded load); no amount in the URL.
  redirect(`/parent?funds=${encodeURIComponent(session.id)}`);
}
