import { sql } from "./db";
import { sendEmail } from "./email";
import { processHeldReleases, releaseAwaitingFunds, recheckHousehold } from "./check-unlocks";
import { PAYOUT_RULES } from "./payout-rules";
import { stripe } from "./stripe";
import { freezeHousehold, isHouseholdPotNegative, refundFreezeReason } from "./fraud";
import { handlePaymentForDeletedHousehold } from "./deleted-family";
import { adminAlertEmails } from "./config-safety";

/** The payment card's Stripe fingerprint for a Checkout session, or null if Stripe can't tell us. */
async function sessionCardFingerprint(sessionId: string): Promise<string | null> {
  try {
    const s = (await Promise.race([
      stripe().checkout.sessions.retrieve(sessionId, { expand: ["payment_intent.payment_method"] }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 4000))
    ])) as { payment_intent?: unknown };
    const pi = s.payment_intent && typeof s.payment_intent === "object" ? (s.payment_intent as { payment_method?: unknown }) : null;
    const pm = pi?.payment_method && typeof pi.payment_method === "object" ? (pi.payment_method as { card?: { fingerprint?: string | null } }) : null;
    return pm?.card?.fingerprint || null;
  } catch {
    return null;
  }
}

/**
 * P103: has this household loaded money with this card before? Earlier loads without a stored
 * fingerprint (older than the P95 backfill) are looked up now, a few at a time, and stored.
 */
async function householdHasSeenCard(householdId: string, sessionId: string, fingerprint: string) {
  const db = sql();
  const rows = (await db`
    SELECT stripe_session_id AS sid, card_fingerprint AS fp
    FROM ledger
    WHERE household_id = ${householdId}::uuid AND kind = 'load'
      AND stripe_session_id IS NOT NULL AND stripe_session_id <> ${sessionId}
    ORDER BY created_at DESC
  `) as { sid: string; fp: string | null }[];
  if (rows.some((r) => r.fp === fingerprint)) return true;
  const started = Date.now();
  for (const r of rows.filter((x) => x.fp === null).slice(0, 3)) {
    if (Date.now() - started > 8000) break;
    const fp = await sessionCardFingerprint(r.sid);
    if (!fp) continue;
    await db`UPDATE ledger SET card_fingerprint = ${fp} WHERE stripe_session_id = ${r.sid} AND card_fingerprint IS NULL`;
    if (fp === fingerprint) return true;
  }
  return false;
}

type Session = {
  id: string;
  amount_total?: number | null;
  currency?: string | null;
  payment_status?: string | null;
  metadata?: { household_id?: string; cents?: string } | null;
  payment_intent?: string | { id?: string } | null;
};

const HOUSEHOLD_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function creditStripeSession(session: Session) {
  if (session.payment_status !== "paid") return false;
  const currency = String(session.currency ?? "").toLowerCase();
  if (currency !== "usd") return false;
  const cents = Number(session.amount_total ?? 0);
  const householdId = session.metadata?.household_id;
  if (!cents || cents <= 0 || cents > 50000 || !householdId) return false;

  const db = sql();
  // P335: a payment for a household that no longer exists (deleted while its checkout was open) used to fail the
  // ledger insert on the household foreign key, so the webhook answered 500 and Stripe retried for days with nobody
  // told. Now: no ledger row; the payment is refunded to the card and the admins are emailed once (deleted-family.ts).
  if (!HOUSEHOLD_UUID.test(householdId)) {
    console.error("checkout credit skipped: household id in the session metadata is not a uuid", session.id);
    return false;
  }
  const liveHousehold = await db`SELECT 1 FROM households WHERE id = ${householdId}::uuid LIMIT 1`;
  if (!liveHousehold[0]) {
    const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
    await handlePaymentForDeletedHousehold({ sessionId: session.id, householdId, amountCents: cents, paymentIntent: pi });
    return false;
  }
  // P91 funds hold: the load is in the pot at once, but it can only pay for gift
  // cards after available_at. Established family (first load older than
  // PAYOUT_RULES.newFamilyDays, and an earlier load already cleared):
  // holdHoursEstablished (0 = no hold). Everyone else: holdHoursNewFamily.
  const history = await db`
    SELECT
      COALESCE(MIN(created_at) < now() - make_interval(days => ${PAYOUT_RULES.newFamilyDays}), false) AS old_enough,
      COALESCE(bool_or(load_review IS DISTINCT FROM 'pending' AND (available_at IS NULL OR available_at <= now())), false) AS any_cleared
    FROM ledger
    WHERE household_id = ${householdId}::uuid AND kind = 'load'
      AND stripe_session_id IS DISTINCT FROM ${session.id}
  `;
  const h = history[0] as { old_enough: boolean; any_cleared: boolean } | undefined;
  let holdHours: number = h?.old_enough && h?.any_cleared ? PAYOUT_RULES.holdHoursEstablished : PAYOUT_RULES.holdHoursNewFamily;
  let note = `Stripe ${session.id}`;

  // P102: re-check the first-week funding cap when the money lands. Checkout
  // sessions opened before earlier ones were paid can push a new family past
  // it. The payment is captured, so it is always credited, but a load over the
  // cap cannot pay for gift cards until the funding window has ended plus the
  // normal new-family hold, and the admins are told so they can refund it.
  const capRows = await db`
    WITH first AS (
      SELECT MIN(created_at) AS at FROM ledger
      WHERE household_id = ${householdId}::uuid AND kind = 'load'
        AND stripe_session_id IS DISTINCT FROM ${session.id}
    )
    SELECT
      (first.at IS NULL OR first.at > now() - make_interval(days => ${PAYOUT_RULES.fundingWindowDays})) AS in_window,
      COALESCE((
        SELECT SUM(amount_cents) FROM ledger l
        WHERE l.household_id = ${householdId}::uuid AND l.kind = 'load'
          AND l.stripe_session_id IS DISTINCT FROM ${session.id}
      ), 0)::int AS loaded,
      CEIL(EXTRACT(EPOCH FROM (
        COALESCE(first.at, now()) + make_interval(days => ${PAYOUT_RULES.fundingWindowDays}, hours => ${PAYOUT_RULES.overCapExtraHours}) - now()
      )) / 3600)::int AS window_hold_hours
    FROM first
  `;
  const cap = capRows[0] as { in_window: boolean; loaded: number; window_hold_hours: number } | undefined;
  let overCap = Boolean(cap?.in_window) && Number(cap?.loaded ?? 0) + cents > PAYOUT_RULES.newFamilyFundingCapCents;
  let loadedBefore = Number(cap?.loaded ?? 0);
  let heldUntil: Date | null = null;
  if (overCap) {
    holdHours = Math.max(holdHours, Number(cap?.window_hold_hours ?? 0), PAYOUT_RULES.holdHoursNewFamily);
    note = `Stripe ${session.id} (over first-week cap, held)`;
  }

  // P103: a family past its first week that pays with a card it never loaded with
  // before waits newCardHoldHours before the money can pay for gift cards. If
  // Stripe can't tell us the card, it is treated as new. First-week families keep
  // their rules above.
  // F2: store the card fingerprint for every load, first week included, so a dispute can find the
  // other families that used the same card. Only families past their first week get the new-card hold.
  const fingerprint: string | null = await sessionCardFingerprint(session.id);
  if (h?.old_enough) {
    const seen = fingerprint ? await householdHasSeenCard(householdId, session.id, fingerprint) : false;
    if (!seen && PAYOUT_RULES.newCardHoldHours > holdHours) {
      holdHours = PAYOUT_RULES.newCardHoldHours;
      note = `${note} (new card, held)`;
    }
  }

  // P189: a family past its first week whose load is more than loadReviewMultiple x its usual load
  // (the median of its earlier loads, not counting loads still under review) and at least
  // loadReviewMinCents goes to admin review. The money is in the balance as usual, but it cannot pay
  // for gift cards until an admin approves it (then the normal hold above still applies).
  let usualCents: number | null = null;
  let loadReview: string | null = null;
  if (h?.old_enough) {
    const usual = await db`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount_cents) AS median, count(*)::int AS n
      FROM ledger
      WHERE household_id = ${householdId}::uuid AND kind = 'load'
        AND stripe_session_id IS DISTINCT FROM ${session.id}
        AND load_review IS DISTINCT FROM 'pending'
    `;
    const u = usual[0] as { median: number | string | null; n: number } | undefined;
    if (u && Number(u.n) > 0 && u.median != null) {
      usualCents = Number(u.median);
      if (cents >= PAYOUT_RULES.loadReviewMinCents && cents > PAYOUT_RULES.loadReviewMultiple * usualCents) {
        loadReview = "pending";
        note = `${note} (large load, admin review)`;
      }
    }
  }

  // P288 (replaces P283's after-the-fact check): the load is written inside a per-family lock, and the first-week cap
  // is decided by the insert itself against the loads already written. Two payments credited at the same moment take
  // turns: the first sees $0 and clears normally; the second sees the first, so only the load that pushes the family
  // over the cap is held (P283 could hold both). One at a time this is exactly the check above.
  const W = PAYOUT_RULES.fundingWindowDays;
  const HN = PAYOUT_RULES.holdHoursNewFamily;
  // P529: the window end keeps the old 24-hour extension; GREATEST below still holds an over-cap load at least HN (7 days).
  const OX = PAYOUT_RULES.overCapExtraHours;
  const CAP = PAYOUT_RULES.newFamilyFundingCapCents;
  const [, insertedRows] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${`credit:${householdId}`}))`,
    db`
    WITH prior AS (
      SELECT MIN(created_at) AS at, COALESCE(SUM(amount_cents), 0)::int AS loaded
      FROM ledger
      WHERE household_id = ${householdId}::uuid AND kind = 'load'
        AND stripe_session_id IS DISTINCT FROM ${session.id}
    ),
    decide AS (
      SELECT prior.loaded,
             ((prior.at IS NULL OR prior.at > now() - make_interval(days => ${W}))
               AND prior.loaded + ${cents} > ${CAP}) AS over,
             COALESCE(prior.at, now()) + make_interval(days => ${W}, hours => ${OX}) AS window_end
      FROM prior
    ),
    ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note, stripe_session_id, available_at, load_review)
      SELECT
        ${householdId}::uuid,
        'load',
        ${cents},
        CASE WHEN decide.over AND NOT ${overCap}::boolean THEN ${note} || ' (over first-week cap, held)' ELSE ${note} END,
        ${session.id},
        CASE WHEN decide.over
             THEN GREATEST(now() + make_interval(hours => ${holdHours}), decide.window_end, now() + make_interval(hours => ${HN}))
             ELSE now() + make_interval(hours => ${holdHours}) END,
        ${loadReview}
      FROM decide
      ON CONFLICT (stripe_session_id) WHERE stripe_session_id IS NOT NULL DO NOTHING
      RETURNING amount_cents, available_at
    )
    UPDATE households
    SET pot_available_cents = pot_available_cents + ins.amount_cents,
        pot_loaded_cents = pot_loaded_cents + ins.amount_cents
    FROM ins, decide
    WHERE households.id = ${householdId}::uuid
    RETURNING ins.amount_cents, ins.available_at, decide.over, decide.loaded
  `
  ]);
  const inserted = insertedRows as { amount_cents: number; available_at: string | Date; over: boolean; loaded: number }[];
  if (!inserted[0]) {
    await applyEarlyDisputesSafe(session.id);
    return false;
  }
  if (inserted[0].over && !overCap) {
    // The other payment was written after this one's first read: held now by the locked insert.
    overCap = true;
    heldUntil = new Date(inserted[0].available_at);
    loadedBefore = Number(inserted[0].loaded);
    console.log("load over first-week cap held after a simultaneous credit", session.id);
  }
  // P116: a dispute or fraud warning for this payment may have arrived before it was credited.
  // P287: so may a refund. This runs after the load is committed, and a refund parks its record before it applies,
  // so whichever side runs last sees both.
  await applyEarlyDisputesSafe(session.id);
  if (fingerprint) {
    await db`UPDATE ledger SET card_fingerprint = ${fingerprint} WHERE stripe_session_id = ${session.id} AND card_fingerprint IS NULL`;
  }

  if (loadReview === "pending") {
    const admins = adminAlertEmails();
    for (const to of admins) {
      try {
        await sendEmail({
          to,
          subject: "LitLoot: large load waiting for review",
          text: `A $${(cents / 100).toFixed(2)} load is more than ${PAYOUT_RULES.loadReviewMultiple}x this family's usual load ($${((usualCents ?? 0) / 100).toFixed(2)}, the median of its earlier loads).\nHousehold ${householdId}\nStripe session ${session.id}\nIt was added to the balance but cannot pay for gift cards until you approve it at /admin. Refund it in Stripe if it looks wrong.`
        });
      } catch (e) {
        console.error("load review email failed", e);
      }
    }
  }

  if (overCap) {
    const admins = adminAlertEmails();
    const until = (heldUntil ?? new Date(Date.now() + holdHours * 3600 * 1000)).toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "medium", timeStyle: "short" });
    for (const to of admins) {
      try {
        await sendEmail({
          to,
          subject: "LitLoot: load over the first-week cap held",
          text: `A $${(cents / 100).toFixed(2)} load went over the $${(PAYOUT_RULES.newFamilyFundingCapCents / 100).toFixed(0)} first-week cap.\nHousehold ${householdId}\nStripe session ${session.id}\nAlready loaded before it: $${(loadedBefore / 100).toFixed(2)}.\nIt was added to the balance but cannot pay for gift cards until ${until} ET. Refund it in Stripe if it looks wrong.`
        });
      } catch (e) {
        console.error("over-cap email failed", e);
      }
    }
  }

  try {
    const parent = await db`
      SELECT u.email FROM users u
      JOIN households h ON h.parent_user_id = u.id
      WHERE h.id = ${householdId}::uuid
      LIMIT 1
    `;
    const to = (parent[0] as { email?: string } | undefined)?.email;
    if (to) {
      await sendEmail({
        to,
        subject: "LitLoot: funds added",
        text: `$${(cents / 100).toFixed(2)} has been added to your LitLoot balance.`
      });
    }
  } catch (e) {
    console.error("funds email failed", e);
  }

  try {
    await releaseAwaitingFunds(householdId);
  } catch (e) {
    console.error("release awaiting funds failed", e);
  }
  try {
    await recheckHousehold(householdId);
  } catch (e) {
    console.error("recheck after credit failed", e);
  }
  return true;
}


/** Reverse a Stripe refund or dispute. Idempotent on refId. Never reverses more than the
 *  original credit minus earlier reversals of the same session. With allowNegative (disputes,
 *  refunds, fraud warnings) the full amount is recorded and the pot may go below 0, so money
 *  already spent on gift cards shows as owed. Without it the pot is never taken below 0. */
export async function reverseStripeCredit(opts: {
  refId: string;
  amountCents: number;
  sessionId: string | null;
  note: string;
  allowNegative?: boolean;
}): Promise<boolean> {
  const allowNegative = Boolean(opts.allowNegative);
  if (!opts.refId || !opts.sessionId || !Number.isFinite(opts.amountCents) || opts.amountCents <= 0) {
    return false;
  }
  const db = sql();
  // P280: reversals of one payment take turns on a per-session lock held for the whole transaction, and the
  // statement below reads what was already reversed AFTER that lock (a new snapshot per statement), so a refund and
  // a dispute recorded at the same moment can no longer each take the full remaining amount (seen: $100 reversed
  // on a $50 payment in 4 of 20 races).
  const note = `${opts.note} ${opts.sessionId}`;
  const [, inserted] = await db.transaction([
    db`SELECT pg_advisory_xact_lock(hashtext(${`reverse:${opts.sessionId}`}))`,
    db`
    WITH load AS (
      SELECT household_id, amount_cents
      FROM ledger
      WHERE stripe_session_id = ${opts.sessionId} AND kind = 'load'
      LIMIT 1
    ),
    prior AS (
      SELECT COALESCE(SUM(amount_cents), 0)::int AS reversed
      FROM ledger
      WHERE kind = 'adjust' AND note LIKE ${"%" + opts.sessionId + "%"}
    ),
    pot AS (
      SELECT h.pot_available_cents
      FROM households h
      JOIN load ON h.id = load.household_id
    ),
    calc AS (
      SELECT
        load.household_id,
        LEAST(
          ${opts.amountCents}::int,
          GREATEST(0, load.amount_cents - prior.reversed),
          CASE WHEN ${allowNegative}::boolean THEN ${opts.amountCents}::int ELSE GREATEST(0, pot.pot_available_cents) END
        ) AS debit
      FROM load, prior, pot
    ),
    ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note, stripe_ref_id)
      SELECT household_id, 'adjust', debit, ${note}, ${opts.refId}
      FROM calc
      WHERE debit > 0
      ON CONFLICT (stripe_ref_id) WHERE stripe_ref_id IS NOT NULL DO NOTHING
      RETURNING amount_cents, household_id
    )
    UPDATE households
    SET pot_available_cents = CASE
      WHEN ${allowNegative}::boolean THEN pot_available_cents - ins.amount_cents
      ELSE GREATEST(0, pot_available_cents - ins.amount_cents)
    END
    FROM ins
    WHERE households.id = ins.household_id
    RETURNING ins.amount_cents
  `
  ]);
  return Boolean((inserted as unknown[])[0]);
}


/**
 * P277: a refund recorded while PENDING (P273) that Stripe later reports as failed or canceled: the money never went
 * back to the card, so the family is credited back exactly what was reversed. Idempotent: the credit-back row has
 * stripe_ref_id "<refund id>:failed" (unique), so replays and both event names (refund.updated,
 * charge.refund.updated) credit once. Nothing happens unless that refund was recorded as a reversal here. The row is
 * an 'adjust' with the NEGATIVE amount and the original note (which holds the Checkout session id), so every sum of
 * reversals (spendable funds, loads under review, the per-session cap in reverseStripeCredit) nets it out.
 * The caller must have read the refund's status from Stripe itself, never from the event body.
 * The family is unfrozen only when the freeze reason is exactly this refund's (any later cause is appended by
 * freezeHousehold), the balance is not negative, and no other Stripe refund or dispute was recorded since the freeze.
 * Held gift cards are then re-checked with every normal hold (nothing is sent past a review or a cap).
 */
export async function restoreFailedRefund(refundId: string): Promise<{ householdId: string; cents: number; unfrozen: boolean } | null> {
  if (!refundId) return null;
  const db = sql();
  const rows = await db`
    WITH orig AS (
      SELECT household_id, amount_cents, note
      FROM ledger
      WHERE stripe_ref_id = ${refundId} AND kind = 'adjust' AND amount_cents > 0
      LIMIT 1
    ),
    ins AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note, stripe_ref_id)
      SELECT household_id, 'adjust', -amount_cents, 'Refund failed, credited back: ' || COALESCE(note, ''), ${refundId + ":failed"}
      FROM orig
      ON CONFLICT (stripe_ref_id) WHERE stripe_ref_id IS NOT NULL DO NOTHING
      RETURNING household_id, amount_cents
    )
    UPDATE households
    SET pot_available_cents = pot_available_cents - ins.amount_cents
    FROM ins
    WHERE households.id = ins.household_id
    RETURNING households.id::text AS household_id, (-ins.amount_cents)::int AS cents
  `;
  const r = rows[0] as { household_id: string; cents: number } | undefined;
  if (!r) return null;
  const unfrozenRows = await db`
    UPDATE households h
    SET frozen_at = NULL, frozen_reason = NULL
    WHERE h.id = ${r.household_id}::uuid
      AND h.frozen_at IS NOT NULL
      AND h.frozen_reason = ${refundFreezeReason(refundId)}
      AND h.pot_available_cents >= 0
      AND NOT EXISTS (
        SELECT 1 FROM ledger o
        WHERE o.household_id = h.id AND o.kind = 'adjust' AND o.stripe_ref_id IS NOT NULL AND o.amount_cents > 0
          AND o.stripe_ref_id <> ${refundId} AND o.created_at >= h.frozen_at
      )
    RETURNING h.id
  `;
  const unfrozen = Boolean(unfrozenRows[0]);
  try {
    for (const to of adminAlertEmails()) {
      await sendEmail({
        to,
        subject: unfrozen ? "LitLoot: household unfrozen (refund failed)" : "LitLoot: refund failed, family credited back",
        text: `A Stripe refund (${refundId}) that was recorded while pending did not go through, so $${(r.cents / 100).toFixed(2)} was credited back.\nHousehold ${r.household_id}\n${unfrozen ? "The freeze came only from that refund, so the household was unfrozen. Gift cards canceled by the freeze stay canceled (their cost was credited back)." : "The household was not unfrozen automatically (not frozen, or frozen for another reason too)."}`
      });
    }
  } catch (e) {
    console.error("refund failed email failed", e);
  }
  try {
    await releaseAwaitingFunds(r.household_id);
    await processHeldReleases(r.household_id);
  } catch (e) {
    console.error("release after failed refund failed", e);
  }
  return { householdId: r.household_id, cents: r.cents, unfrozen };
}

/**
 * P116: Stripe can deliver charge.dispute.created (or an early fraud warning) before the
 * checkout credit is written (seen live: about 440 ms). The webhook then freezes the family
 * from the Checkout session's metadata and parks an 'early_dispute' row in money_records_archive.
 * When the load row exists, this applies those rows: freeze (idempotent) and, for a dispute,
 * record the reversal (idempotent on the dispute id). Safe to call any number of times.
 */
export async function applyEarlyDisputes(sessionId: string) {
  const db = sql();
  const rows = (await db`
    SELECT household_id::text AS household_id, record
    FROM money_records_archive
    WHERE source = 'early_dispute' AND record->>'session_id' = ${sessionId}
    ORDER BY archived_at
  `) as { household_id: string | null; record: { event_id?: string; kind?: string; amount_cents?: number | string | null } }[];
  for (const r of rows) {
    const eventId = String(r.record?.event_id ?? "");
    if (!r.household_id || !eventId) continue;
    // P282: a refund that reached us before the payment was credited. Reverse it now (idempotent on the refund id),
    // freezing only if the balance can't cover it, like a refund recorded after the credit. One that failed or was
    // canceled before the credit landed is marked 'canceled' and skipped.
    if (r.record.kind === "refund") {
      const amount = Number(r.record.amount_cents ?? 0);
      if ((r.record as { canceled?: boolean }).canceled || amount <= 0) continue;
      const applied = await reverseStripeCredit({ refId: eventId, amountCents: amount, sessionId, note: `Stripe refund ${eventId}`, allowNegative: true });
      console.log("early refund applied", eventId, amount, applied);
      if (applied && (await isHouseholdPotNegative(r.household_id))) await freezeHousehold(r.household_id, refundFreezeReason(eventId));
      continue;
    }
    await freezeHousehold(r.household_id, `Stripe ${r.record.kind ?? "dispute"} ${eventId}`);
    const amount = Number(r.record.amount_cents ?? 0);
    if (r.record.kind === "dispute" && amount > 0) {
      const applied = await reverseStripeCredit({ refId: eventId, amountCents: amount, sessionId, note: `Stripe dispute ${eventId}`, allowNegative: true });
      console.log("early dispute applied", eventId, amount, applied);
    }
  }
  return rows.length;
}

async function applyEarlyDisputesSafe(sessionId: string) {
  try {
    await applyEarlyDisputes(sessionId);
  } catch (e) {
    console.error("early dispute apply failed", sessionId, e instanceof Error ? e.message : e);
  }
}
