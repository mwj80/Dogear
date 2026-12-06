import Link from "next/link";
import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { stripe } from "@/lib/stripe";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { creditStripeSession } from "@/lib/credit-stripe";
import { ensureSchema } from "@/lib/ensure-schema";

export default async function FundsSuccessPage({
  searchParams
}: {
  searchParams: Promise<{ session_id?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  const sessionId = params.session_id;
  if (!sessionId) redirect("/parent/funds");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  await ensureSchema();

  const session = await stripe().checkout.sessions.retrieve(sessionId);
  if (session.payment_status !== "paid") {
    return (
      <main>
        <h1>Payment not completed</h1>
        <p><Link href="/parent/funds">Back to Add Funds</Link></p>
      </main>
    );
  }

  const hid = session.metadata?.household_id;
  if (!session.amount_total || hid !== household.household_id) {
    return (
      <main>
        <h1>Could not apply funds</h1>
        <p><Link href="/parent/funds">Back to Add Funds</Link></p>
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

  redirect(`/parent?funds=${session.amount_total}`);
}
