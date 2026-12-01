import { NextRequest, NextResponse } from "next/server";
import { stripe } from "@/lib/stripe";
import { creditStripeSession } from "@/lib/credit-stripe";
import { ensureSchema } from "@/lib/ensure-schema";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!sig || !secret) {
    return NextResponse.json({ error: "Webhook not configured" }, { status: 400 });
  }

  let event;
  try {
    event = stripe().webhooks.constructEvent(body, sig, secret);
  } catch (err) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  if (
    event.type === "checkout.session.completed" ||
    event.type === "checkout.session.async_payment_succeeded"
  ) {
    const session = event.data.object as {
      id: string;
      amount_total?: number | null;
      payment_status?: string;
      metadata?: { household_id?: string; cents?: string };
    };
    await ensureSchema();
    await creditStripeSession(session);
  }

  return NextResponse.json({ received: true });
}
