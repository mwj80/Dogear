import { sql } from "./db";
import { sendEmail } from "./email";
import { freezeHousehold } from "./fraud";
import { cancelTremendousReward } from "./tremendous";
import { stripe } from "./stripe";

/**
 * P105 (H2): a Stripe dispute or early fraud warning arrived for a payment whose family can no
 * longer be found in the live ledger (the account was deleted, or the credit never landed).
 * Look the payment up in money_records_archive (written by deleteAccount), cancel the
 * archived gift cards Tremendous will still cancel, freeze a live account that signed up again
 * with the same email, and email the admins what was found. No schema change: the archive
 * table already exists, and a 'payment_alert' row in it makes the email once per Stripe event.
 */

const MAX_CANCEL_CALLS = 20;
const OPEN_STATUSES = new Set(["pending", "sent", "unmatched", "failed"]);

function adminEmails() {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

function usd(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

type ArchivedLoad = {
  household_id: string | null;
  user_email: string | null;
  clerk_user_id: string | null;
  amount_cents: number | null;
  created_at: string | null;
};

/** The deleted family's load row for a Checkout session, from money_records_archive. */
export async function archivedLoadForSession(sessionId: string): Promise<ArchivedLoad | null> {
  const rows = (await sql()`
    SELECT household_id::text AS household_id, user_email, clerk_user_id,
           (record->>'amount_cents')::int AS amount_cents, record->>'created_at' AS created_at
    FROM money_records_archive
    WHERE source = 'ledger' AND record->>'stripe_session_id' = ${sessionId} AND record->>'kind' = 'load'
    ORDER BY archived_at
    LIMIT 1
  `) as ArchivedLoad[];
  return rows[0] ?? null;
}

type ArchivedRelease = {
  status?: string;
  reward_id?: string;
  retry_count?: number | string | null;
  cost_cents?: number | string | null;
};

async function archivedReleases(householdId: string) {
  const rows = (await sql()`
    SELECT record FROM money_records_archive
    WHERE source = 'reward_release' AND household_id = ${householdId}::uuid
    ORDER BY archived_at
  `) as { record: ArchivedRelease }[];
  return rows.map((r) => r.record ?? {});
}

/** Live households whose parent signed up again with the archived email. */
async function liveHouseholdsForEmail(email: string | null) {
  const e = (email ?? "").trim().toLowerCase();
  if (!e || !e.includes("@") || e.endsWith("@users.invalid")) return [];
  const rows = (await sql()`
    SELECT h.id::text AS id
    FROM users u JOIN households h ON h.parent_user_id = u.id
    WHERE lower(u.email) = ${e}
  `) as { id: string }[];
  return rows.map((r) => r.id);
}

export async function handleUnknownFamilyPayment(o: {
  kind: "dispute" | "early fraud warning";
  eventId: string;
  sessionId: string;
  chargeId?: string | null;
  amountCents?: number | null;
}) {
  const db = sql();
  const archived = await archivedLoadForSession(o.sessionId);
  const lines: string[] = [];
  let cancelSummary = "";
  const frozenLive: string[] = [];

  if (archived?.household_id) {
    const releases = await archivedReleases(archived.household_id);
    const byStatus = new Map<string, { n: number; cents: number }>();
    for (const r of releases) {
      const s = String(r.status ?? "unknown");
      const cur = byStatus.get(s) ?? { n: 0, cents: 0 };
      cur.n += 1;
      cur.cents += Number(r.cost_cents ?? 0) || 0;
      byStatus.set(s, cur);
    }
    // Ask Tremendous to cancel what may still be unredeemed (same ids the freeze uses).
    let calls = 0, canceled = 0, refused = 0, untried = 0;
    for (const r of releases) {
      if (!OPEN_STATUSES.has(String(r.status)) || !r.reward_id) continue;
      const ids = [`reward-${r.reward_id}`];
      for (let n = 1; n <= Number(r.retry_count ?? 0) && n <= 5; n++) ids.push(`reward-${r.reward_id}-retry-${n}`);
      let result: "canceled" | "not_found" | "refused" = "not_found";
      for (const id of ids) {
        if (calls >= MAX_CANCEL_CALLS) { untried += 1; result = "not_found"; break; }
        calls += 1;
        const c = await cancelTremendousReward(id);
        if (c === "canceled") { result = "canceled"; break; }
        if (c === "refused") result = "refused";
      }
      if (result === "canceled") canceled += 1;
      else if (result === "refused") refused += 1;
    }
    cancelSummary = `Gift cards: ${releases.length} archived (${[...byStatus].map(([s, v]) => `${v.n} ${s}, ${usd(v.cents)}`).join("; ") || "none"}). Canceled at Tremendous now: ${canceled}. Refused (probably already redeemed): ${refused}.${untried ? ` Not tried (limit of ${MAX_CANCEL_CALLS} calls): ${untried}.` : ""}`;

    // Same person signed up again: freeze that account the way a dispute on it would.
    for (const hid of await liveHouseholdsForEmail(archived.user_email)) {
      await freezeHousehold(hid, `Stripe ${o.kind} ${o.eventId} on a deleted account with the same email`);
      frozenLive.push(hid);
    }
    lines.push(
      `Found in the deleted-account archive.`,
      `Deleted household: ${archived.household_id}`,
      `Parent email: ${archived.user_email ?? "unknown"}`,
      `Original payment: ${archived.amount_cents != null ? usd(archived.amount_cents) : "unknown"} on ${archived.created_at ?? "unknown date"}`,
      cancelSummary,
      frozenLive.length
        ? `Same email signed up again; frozen: ${frozenLive.join(", ")}.`
        : "No live account with the same email."
    );
  } else {
    lines.push(
      "No live ledger row and no deleted-account archive record for this payment.",
      "The credit may never have been applied, or the payment was not made through LitLoot Add funds."
    );
  }

  // Once per Stripe event and outcome (P116): a redelivery that finds the same thing stays quiet, but a
  // 'no family' alert never blocks a later alert for the same event that finds the family in the archive.
  const claimed = await db`
    INSERT INTO money_records_archive (household_id, user_email, source, record)
    SELECT NULL::uuid, ${archived?.user_email ?? null}::text, 'payment_alert',
           jsonb_build_object('event_id', ${o.eventId}::text, 'kind', ${o.kind}::text, 'session_id', ${o.sessionId}::text, 'outcome', ${archived ? "archived" : "none"}::text)
    WHERE NOT EXISTS (
      SELECT 1 FROM money_records_archive WHERE source = 'payment_alert' AND record->>'event_id' = ${o.eventId}
        AND COALESCE(record->>'outcome', '') = ${archived ? "archived" : "none"}::text
    )
    RETURNING id
  `;
  if (!claimed[0]) return { emailed: false, found: Boolean(archived), frozenLive };

  const subject = archived
    ? `LitLoot: ${o.kind} on a deleted account`
    : `LitLoot: ${o.kind} on a payment with no family`;
  const text = [
    `A Stripe ${o.kind} arrived for a payment whose family is not in the live ledger.`,
    `Event: ${o.eventId}`,
    o.chargeId ? `Charge: ${o.chargeId}` : "",
    `Checkout session: ${o.sessionId}`,
    o.amountCents ? `Amount: ${usd(o.amountCents)}` : "",
    "",
    ...lines
  ].filter((l, i, a) => l !== "" || a[i - 1] !== "").join("\n");
  for (const to of adminEmails()) {
    await sendEmail({ to, subject, text });
  }
  return { emailed: true, found: Boolean(archived), frozenLive };
}

/**
 * P335: a Checkout payment completed for a household that no longer exists (the parent deleted the account while a
 * checkout was still open, then paid). Before this the credit's ledger insert failed on the household foreign key, the
 * webhook answered 500, and Stripe retried for days with nobody told. Now nothing is written to the ledger: the whole
 * payment is refunded to the card (one Stripe idempotency key per Checkout session, so a redelivery gets the SAME
 * refund back, never a second one), and the admins get one email per session (a 'deleted_family_load' marker row in
 * money_records_archive, the same once-only pattern as 'payment_alert'; no schema change). If the refund can't be
 * made, the email says to refund it by hand. Never throws: the caller answers Stripe 200.
 */
export async function handlePaymentForDeletedHousehold(o: {
  sessionId: string;
  householdId: string;
  amountCents: number;
  paymentIntent?: string | null;
}): Promise<{ refunded: boolean; refundId: string | null; emailed: boolean }> {
  let refundId: string | null = null;
  let refundStatus = "";
  let refundError = "";
  try {
    let pi = o.paymentIntent ?? null;
    if (!pi) {
      const s = (await stripe().checkout.sessions.retrieve(o.sessionId)) as { payment_intent?: unknown };
      const raw = s.payment_intent;
      pi = typeof raw === "string" ? raw : raw && typeof raw === "object" ? String((raw as { id?: unknown }).id ?? "") || null : null;
    }
    if (!pi) {
      refundError = "no payment intent on the Checkout session";
    } else {
      const refund = (await stripe().refunds.create(
        {
          payment_intent: pi,
          reason: "requested_by_customer",
          metadata: { purpose: "deleted_family_payment", household_id: o.householdId, session_id: o.sessionId }
        },
        { idempotencyKey: `deleted-family-load-${o.sessionId}` }
      )) as { id?: string; status?: string | null };
      refundId = refund.id ?? null;
      refundStatus = String(refund.status ?? "");
      if (refundStatus === "failed" || refundStatus === "canceled") refundError = `refund ${refundStatus}`;
    }
  } catch (e) {
    refundError = e instanceof Error ? e.message : String(e);
  }
  const refunded = Boolean(refundId) && !refundError;
  console.log("payment for deleted household", o.sessionId, refunded ? `refunded ${refundId} ${refundStatus}` : `not refunded: ${refundError}`);

  let emailed = false;
  try {
    const db = sql();
    const claimed = await db`
      INSERT INTO money_records_archive (household_id, source, record)
      SELECT ${o.householdId}::uuid, 'deleted_family_load',
             jsonb_build_object('session_id', ${o.sessionId}::text, 'amount_cents', ${o.amountCents}::int,
                                'refund_id', ${refundId}::text, 'refunded', ${refunded}::boolean)
      WHERE NOT EXISTS (
        SELECT 1 FROM money_records_archive WHERE source = 'deleted_family_load' AND record->>'session_id' = ${o.sessionId}
          AND (record->>'refunded')::boolean = ${refunded}::boolean
      )
      RETURNING id
    `;
    if (claimed[0]) {
      const archived = await archivedLoadForSession(o.sessionId).catch(() => null);
      const parentEmail = (await sql()`
        SELECT user_email FROM money_records_archive
        WHERE household_id = ${o.householdId}::uuid AND user_email IS NOT NULL
        ORDER BY archived_at LIMIT 1
      `.catch(() => [])) as { user_email?: string | null }[];
      const text = [
        `A Stripe payment completed for a household that no longer exists (the account was deleted while a checkout was open). Nothing was added to any balance.`,
        "",
        `Checkout session: ${o.sessionId}`,
        `Amount: ${usd(o.amountCents)}`,
        `Deleted household: ${o.householdId}`,
        `Parent email (from the deleted-account archive): ${parentEmail[0]?.user_email ?? "not found"}`,
        archived ? "This session was already credited before the delete (see the archive)." : "",
        refunded
          ? `Refunded in full to the card automatically: ${refundId} (${refundStatus}).`
          : `The automatic refund did NOT go through (${refundError || "unknown"}). Refund this payment by hand in Stripe.`,
        `Time: ${new Date().toISOString()}`
      ].filter(Boolean).join("\n");
      for (const to of adminEmails()) await sendEmail({ to, subject: refunded ? "LitLoot: payment for a deleted account refunded" : "LitLoot: payment for a deleted account needs a refund", text });
      emailed = true;
    }
  } catch (e) {
    console.error("deleted household payment alert failed", o.sessionId, e instanceof Error ? e.message : e);
  }
  return { refunded, refundId, emailed };
}
