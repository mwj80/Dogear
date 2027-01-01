import { revalidatePath } from "next/cache";
import { sql } from "./db";
import { ensurePageLog } from "./page-log";
import { bookIsFinishedWithTolerance, ensureBookLocationCount } from "./book-locations";
import { createTremendousLink, getTremendousOrderLink } from "./tremendous";
import { sendEmail } from "./email";
import { PARENT_DASHBOARD_URL, sendCardReadyEmail } from "./card-ready-email";
import { unlockEmailText } from "./unlock-email";
import { rewardDisplayName } from "./reward-text";
import { dayIn, dayOfIn, shiftDay } from "./today";
import { childTimeZone } from "./family-time-zone";
import { cancelIfFrozen, isChildHouseholdFrozen, isHouseholdFrozen } from "./fraud";
import { PAYOUT_RULES, REWARD_LIMITS, PAID_REWARD_TYPES } from "./payout-rules";
import { brandOfProduct } from "./curated-rewards";
import { oneLine } from "./form-text";
import { NOTICE_NAME_MAX, noticeName } from "./notice-text";
import { adminAlertEmails } from "./config-safety";

type RewardRow = {
  id: string;
  household_id: string;
  child_id: string;
  cost_cents: number;
  face_value: string;
  reward_type: string;
  criteria_type: string;
  scope: string;
  book_id: string | null;
  criteria_json: { pages?: number; days?: number; mode?: string } | string | null;
};

function criteriaOf(reward: RewardRow) {
  const json =
    typeof reward.criteria_json === "string"
      ? (JSON.parse(reward.criteria_json) as {
          pages?: number;
          days?: number;
          mode?: string;
        })
      : reward.criteria_json;
  const mode =
    reward.scope === "any" || json?.mode === "read" ? "read" : "reach";
  return {
    pages: Number(json?.pages ?? 0),
    days: Number(json?.days ?? 0),
    mode
  };
}

/** P170: why a paid reward must not unlock, or null when it is fine. Free rewards are never blocked.
 *  P175: no exception for older rewards; a paid reward without a baseline for its mode never unlocks,
 *  whenever it was made. */
export function paidRewardProblem(reward: RewardRow, json: Record<string, unknown>): string | null {
  if (!(Number(reward.cost_cents) > 0)) return null;
  const has = (k: string) => json[k] != null && Number.isFinite(Number(json[k]));
  if (reward.criteria_type === "daily_streak") {
    return (reward as { created_at?: string }).created_at ? null : "streak without a start day";
  }
  if (reward.criteria_type === "total_pages") {
    const raw = json.mode;
    if (raw !== "read" && raw !== "reach") return `unknown goal mode ${JSON.stringify(raw ?? null).slice(0, 20)}`;
  } else if (reward.criteria_type !== "finish_book") {
    return "unknown goal type";
  }
  const needsPages = reward.scope === "any" || json.mode === "read";
  if (reward.criteria_type === "finish_book" && reward.scope !== "any") {
    return has("loc_at_create") ? null : "no starting place";
  }
  if (needsPages) return has("pages_at_create") ? null : "no starting page count";
  return has("loc_at_create") ? null : "no starting place";
}

const MAX_STREAK_SCAN_DAYS = 4000;

export function streakEndingToday(
  byDay: Map<string, number>,
  today: string,
  perDay: number
) {
  // P393: a per-day goal of 0 (or a missing / non-number goal) made every day count, so the loop below never ended
  // and the kid page, parent kid page and book page hung until the server timed out. No goal, no streak.
  if (!(perDay > 0)) return 0;
  let cursor = (byDay.get(today) ?? 0) < perDay ? shiftDay(today, -1) : today;
  let streak = 0;
  // A reward can ask for at most 3650 days (MAX_STREAK_DAYS), so counting further back never changes an answer.
  while (streak < MAX_STREAK_SCAN_DAYS) {
    if ((byDay.get(cursor) ?? 0) < perDay) break;
    streak += 1;
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

async function spendAndUnlock(loaded: RewardRow, note: string): Promise<RewardRow | false> {
  const db = sql();

  // Claim first so a second check cannot spend again. F1: take the cost, card and face value from
  // the row the claim actually changed, not from the copy read earlier in the loop. A parent edit
  // that landed in between would otherwise leave the debit, the recorded amount and the caps on the
  // old value.
  // P185: at most REWARD_LIMITS.maxPaidUnlocksPerKidPerDay paid unlocks per kid per America/New_York
  // day. One more stays active (no unlock, no debit, no card) and can unlock on a later day. The kid's
  // row is locked first, so two saves at the same instant are counted one after the other.
  const paidTypes = [...PAID_REWARD_TYPES] as string[];
  const [, claimed] = await db.transaction([
    db`SELECT id FROM children WHERE id = ${loaded.child_id}::uuid FOR UPDATE`,
    db`
    UPDATE rewards
    SET status = 'unlocked',
        unlocked_at = now()
    WHERE id = ${loaded.id}::uuid AND status = 'active'
      AND (
        NOT (rewards.cost_cents > 0 OR rewards.reward_type = ANY(${paidTypes}::text[]))
        OR (
          SELECT count(*) FROM rewards o
          WHERE o.child_id = rewards.child_id
            AND o.id <> rewards.id
            AND o.unlocked_at IS NOT NULL
            AND o.unlocked_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
            AND (o.cost_cents > 0 OR o.reward_type = ANY(${paidTypes}::text[]))
        ) < ${REWARD_LIMITS.maxPaidUnlocksPerKidPerDay}
      )
    RETURNING cost_cents, face_value, reward_type, criteria_json
  `
  ]);
  const fresh = claimed[0] as Pick<RewardRow, "cost_cents" | "face_value" | "reward_type" | "criteria_json"> | undefined;
  if (!fresh) return false;
  const reward: RewardRow = { ...loaded, ...fresh };

  const cost = Number(reward.cost_cents);
  // P278: never a negative debit. A family that owes money (balance below 0 after a refund or dispute of spent
  // funds, then unfrozen by an admin) used to have LEAST(balance, cost) "spend" the negative balance: the balance
  // jumped to 0 and the debt moved into this reward's shortfall. Now the balance stays owed and the whole cost is
  // the shortfall, paid only once the debt is cleared.
  const debit = await db`
    WITH locked AS (
      SELECT pot_available_cents
      FROM households
      WHERE id = ${reward.household_id}::uuid
      FOR UPDATE
    )
    UPDATE households h
    SET pot_available_cents = h.pot_available_cents - GREATEST(0, LEAST(h.pot_available_cents, ${cost}))
    FROM locked
    WHERE h.id = ${reward.household_id}::uuid
    RETURNING GREATEST(0, LEAST(locked.pot_available_cents, ${cost})) AS spent
  `;
  const spend = Number((debit[0] as { spent: number } | undefined)?.spent ?? 0);
  const shortfall = Math.max(0, cost - spend);

  if (spend > 0) {
    await db`
      INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
      VALUES (
        ${reward.household_id}::uuid,
        'spend',
        ${spend},
        ${reward.id}::uuid,
        ${note}
      )
    `;
  }
  await db`
    UPDATE rewards
    SET shortfall_cents = ${shortfall}
    WHERE id = ${reward.id}::uuid
  `;
  return reward;
}

function providerFor(rewardType: string) {
  if (rewardType === "robux") return "roblox";
  if (rewardType === "clash_royale") return "clash_royale";
  if (rewardType === "gift_card") return "gift_card";
  return null;
}

/** P319: who Tremendous is told the gift card is for: the PARENT's name (Settings > your name) and email, never the
 *  child's. With no parent name saved the neutral "LitLoot family" is used. No child name or id leaves the app in a
 *  Tremendous order (the only other field is our external_id, reward-<reward id>). */
export const NEUTRAL_RECIPIENT_NAME = "LitLoot family";

export async function recipientForChild(childId: string) {
  const db = sql();
  const rows = await db`
    SELECT u.display_name AS parent_name, u.email
    FROM children c
    JOIN households h ON h.id = c.household_id
    JOIN users u ON u.id = h.parent_user_id
    WHERE c.id = ${childId}::uuid
    LIMIT 1
  `;
  const row = rows[0] as { parent_name?: string | null; email?: string } | undefined;
  return { name: oneLine(row?.parent_name).slice(0, 60) || NEUTRAL_RECIPIENT_NAME, email: row?.email || "" };
}

function emailOk(email: string) {
  return !!email && !email.toLowerCase().endsWith(".invalid");
}

async function queueRelease(reward: RewardRow, childId: string) {
  const provider = providerFor(reward.reward_type);
  if (!provider) return;
  const db = sql();
  // Game-account IDs are mothballed for gift cards. Reserved for future direct-to-game transfers.
  const identifier = "";

  const json = typeof reward.criteria_json === "string"
    ? JSON.parse(reward.criteria_json || "{}")
    : reward.criteria_json || {};
  const productId = json.tremendous_product_id as string | undefined;
  const amount = Number(json.tremendous_amount || 0) || Math.max(1, Number(reward.cost_cents || 0) / 100 || 5);

  const shortRow = await db`
    SELECT shortfall_cents FROM rewards WHERE id = ${reward.id}::uuid LIMIT 1
  `;
  const shortfall = Number(
    (shortRow[0] as { shortfall_cents?: number } | undefined)?.shortfall_cents ?? 0
  );

  const code: string | null = null;
  let status: string;
  let note = "";
  if (!productId) {
    status = "failed";
    note = "needs_product";
  } else if (shortfall > 0) {
    status = "awaiting_funds";
  } else {
    const recipient = await recipientForChild(childId);
    if (!emailOk(recipient.email)) {
      status = "failed";
      note = "needs_email";
    } else {
      // P91: never order straight away. Park the release as held, then let
      // tryOrderRelease apply the first-payout review, the funds hold and the
      // daily cap before it calls Tremendous.
      status = "held";
      note = "checking";
    }
  }

  const inserted = await db`
    INSERT INTO reward_releases (reward_id, child_id, provider, identifier, face_value, status, code, amount_cents)
    VALUES (
      ${reward.id}::uuid,
      ${childId}::uuid,
      ${provider},
      ${note || identifier},
      ${reward.face_value},
      ${status},
      ${code},
      ${Math.round(amount * 100)}
    )
    ON CONFLICT (reward_id) DO NOTHING
    RETURNING id::text AS id
  `;
  const releaseId = (inserted[0] as { id?: string } | undefined)?.id;
  if (releaseId && status === "held") await tryOrderRelease(releaseId);
  // 365: a freeze can land after the unlock check read "not frozen" and after the freeze's own cancel pass, but before this
  // release row existed. A held card is covered by tryOrderRelease (P192). An awaiting_funds or failed one is not, so run the
  // same cancel pass here: it is a no-op unless the family is frozen, and it credits the reward's spend back (once).
  else if (releaseId) await cancelIfFrozen(reward.household_id);
}

type HoldReason = "frozen" | "first_review" | "review" | "clearing" | "load_review" | "daily_cap" | "weekly_cap" | "new_family_cap" | "site_cap";

function payoutAdminEmails() {
  return adminAlertEmails();
}

/** Why a release may not be ordered yet, or null when it may. */
async function holdReason(release: {
  id: string;
  reward_id: string;
  household_id: string;
  amount_cents: number;
  reviewed_at: string | null;
  review_result?: string | null;
  product_id?: string | null;
}, opts: { skipSiteCap?: boolean; skipWeeklyCap?: boolean; skipNewFamilyCap?: boolean } = {}): Promise<{ reason: HoldReason; until: string | null } | null> {
  const db = sql();
  if (await isHouseholdFrozen(release.household_id)) return { reason: "frozen", until: null };

  if (PAYOUT_RULES.firstPayoutReview && !release.reviewed_at) {
    const prior = await db`
      SELECT 1
      FROM reward_releases rr
      JOIN rewards r ON r.id = rr.reward_id
      WHERE r.household_id = ${release.household_id}::uuid
        AND rr.id <> ${release.id}::uuid
        AND rr.status <> 'canceled'
        AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
        AND (rr.ordered_at IS NOT NULL OR rr.review_result IN ('approved', 'approved_review'))
      LIMIT 1
    `;
    if (!prior[0]) return { reason: "first_review", until: null };
  }

  // P103: a family past its first week (first load older than newFamilyDays) gets
  // the same admin review for any card of reviewAtOrAboveCents or more. Approve = reviewed.
  // P188: a family's age is the age of its first load (no load yet = new).
  const ageRows = await db`
    SELECT COALESCE(MIN(created_at) < now() - make_interval(days => ${PAYOUT_RULES.newFamilyDays}), false) AS older,
           COALESCE(MIN(created_at) < now() - make_interval(days => ${PAYOUT_RULES.visaReviewUntilFamilyDays}), false) AS visa_ok,
           COALESCE(MIN(created_at) < now() - make_interval(days => ${PAYOUT_RULES.weeklyCapRaiseAtFamilyDays}), false) AS weekly_older
    FROM ledger
    WHERE household_id = ${release.household_id}::uuid AND kind = 'load'
  `;
  const age = (ageRows[0] as { older?: boolean; visa_ok?: boolean; weekly_older?: boolean } | undefined) ?? {};
  if (!release.reviewed_at && Number(release.amount_cents) >= PAYOUT_RULES.reviewAtOrAboveCents) {
    if (age.older) return { reason: "review", until: null };
  }
  // P528 (Matt, Dec 14): during a family's first newFamilyDays (first load under 7 days old, or no load yet), EVERY gift
  // card waits for an admin, whatever the amount or brand (the $25-and-up rule above used to apply only to older
  // families, so a new family's cards under $25, and its $25 cards, went out unreviewed after the first one).
  // Same review as above: approval ('approved_review') still waits for the family's funds to clear.
  if (!release.reviewed_at && !age.older) return { reason: "review", until: null };
  // P188: every Visa card (any amount) waits for an admin until the family is
  // visaReviewUntilFamilyDays old. Same review as above: approval still waits for funds to clear.
  if (!release.reviewed_at && !age.visa_ok && brandOfProduct(release.product_id) === "Visa") {
    return { reason: "review", until: null };
  }

  // Gift cards can only be paid from loads that have cleared, net of refunds and
  // disputes and of gift cards already ordered. Loads from before P91 have no
  // available_at and count as cleared. A first card an admin approved skips the wait:
  // its loads count as cleared (reversals and cards already sent still count).
  // P172: a $25-and-up review approval ('approved_review') does not skip it.
  const approved = release.review_result === "approved";
  // P189: a load waiting for admin review ('pending') never counts as cleared, not even for an approved
  // first card, until an admin approves the load. A refund or dispute of a load still under review is
  // left out of 'reversed' too (the load itself is not counted), so it is not taken twice.
  const funds = await db`
    SELECT
      COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'load' AND l.load_review IS DISTINCT FROM 'pending' AND (l.available_at IS NULL OR l.available_at <= now() OR ${approved}::boolean)), 0)::int AS cleared,
      (
        SELECT COALESCE(SUM(GREATEST(0, p.amount_cents - COALESCE((
          SELECT SUM(a.amount_cents) FROM ledger a
          WHERE a.household_id = p.household_id AND a.kind = 'adjust' AND a.stripe_ref_id IS NOT NULL
            AND a.note LIKE '%' || p.stripe_session_id || '%'
        ), 0))), 0)::int
        FROM ledger p
        WHERE p.household_id = ${release.household_id}::uuid AND p.kind = 'load' AND p.load_review = 'pending'
      ) AS in_review,
      COALESCE(SUM(l.amount_cents) FILTER (
        WHERE l.kind = 'adjust' AND l.stripe_ref_id IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM ledger p
            WHERE p.household_id = l.household_id AND p.kind = 'load' AND p.load_review = 'pending'
              AND l.note LIKE '%' || p.stripe_session_id || '%'
          )
      ), 0)::int AS reversed,
      -- P281: a card's cost is its spends minus shortfall covers given back after a failed order (each failed try
      -- writes a 'Cover shortfall' spend and an equal refund); summing only the spends made a paid card "need" more
      -- than it cost after a Tremendous outage and held it as clearing for good.
      (COALESCE(SUM(l.amount_cents) FILTER (
        WHERE l.kind = 'spend' AND l.reward_id IN (
          SELECT rr.reward_id FROM reward_releases rr
          WHERE rr.ordered_at IS NOT NULL AND rr.status <> 'canceled' AND rr.id <> ${release.id}::uuid
        )
      ), 0) - COALESCE(SUM(l.amount_cents) FILTER (
        WHERE l.kind = 'adjust' AND l.note = 'Refund shortfall after order failure' AND l.reward_id IN (
          SELECT rr.reward_id FROM reward_releases rr
          WHERE rr.ordered_at IS NOT NULL AND rr.status <> 'canceled' AND rr.id <> ${release.id}::uuid
        )
      ), 0))::int AS paid_out,
      (COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'spend' AND l.reward_id = ${release.reward_id}::uuid), 0)
        - COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'adjust' AND l.note = 'Refund shortfall after order failure' AND l.reward_id = ${release.reward_id}::uuid), 0))::int AS need,
      COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'spend' AND l.reward_id IS NULL AND l.note LIKE 'Purchase: %'), 0)::int AS books,
      MIN(l.available_at) FILTER (WHERE l.kind = 'load' AND l.load_review IS DISTINCT FROM 'pending' AND l.available_at > now())::text AS next_clear,
      COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'load' AND l.load_review IS DISTINCT FROM 'pending' AND l.available_at > now() AND NOT ${approved}::boolean), 0)::int AS clearing_later
    FROM ledger l
    WHERE l.household_id = ${release.household_id}::uuid
  `;
  const f = funds[0] as { cleared: number; in_review: number; reversed: number; paid_out: number; need: number; books: number; next_clear: string | null; clearing_later: number };
  // P193: money already spent on books (ledger 'spend' rows written by addOrBuyBook, note
  // 'Purchase: <title>', no reward) is not available for gift cards either.
  const spendable = Number(f.cleared) - Number(f.reversed) - Number(f.paid_out) - Number(f.books);
  if (spendable < Number(f.need)) {
    // P189: if only a load under review would cover it, say so (it waits for the admin, not a date).
    if (Number(f.in_review) > 0 && spendable + Number(f.clearing_later) < Number(f.need)) {
      return { reason: "load_review", until: null };
    }
    return { reason: "clearing", until: f.next_clear };
  }

  const today = await db`
    SELECT COALESCE(SUM(rr.amount_cents), 0)::int AS cents
    FROM reward_releases rr
    JOIN rewards r ON r.id = rr.reward_id
    WHERE r.household_id = ${release.household_id}::uuid
      AND rr.id <> ${release.id}::uuid
      AND rr.status <> 'canceled'
      AND rr.ordered_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
  `;
  const orderedToday = Number((today[0] as { cents: number }).cents);
  if (orderedToday > 0 && orderedToday + Number(release.amount_cents) > PAYOUT_RULES.dailyPayoutCapCents) {
    return { reason: "daily_cap", until: null };
  }

  // P189: rolling 7-day ceiling per family ($200 until the family's first load is 60 days old, then
  // $250). A card that would go over waits until enough of the week's earlier cards are 7 days old.
  // P195: an admin "send now" on a weekly_cap card skips this one limit only (opts.skipWeeklyCap).
  if (!opts.skipWeeklyCap) {
    const ceiling = age.weekly_older ? PAYOUT_RULES.weeklyPayoutCapOlderCents : PAYOUT_RULES.weeklyPayoutCapCents;
    const week = (await db`
      SELECT COALESCE(rr.amount_cents, 0)::int AS cents, (rr.ordered_at + interval '7 days')::text AS frees_at
      FROM reward_releases rr
      JOIN rewards r ON r.id = rr.reward_id
      WHERE r.household_id = ${release.household_id}::uuid
        AND rr.id <> ${release.id}::uuid
        AND rr.status <> 'canceled'
        AND rr.ordered_at > now() - interval '7 days'
      ORDER BY rr.ordered_at, rr.id
    `) as { cents: number; frees_at: string }[];
    const weekTotal = week.reduce((n, w) => n + Number(w.cents), 0);
    const over = weekTotal + Number(release.amount_cents) - ceiling;
    if (over > 0) {
      let freed = 0;
      let until: string | null = null;
      for (const w of week) {
        freed += Number(w.cents);
        if (freed >= over) { until = w.frees_at; break; }
      }
      return { reason: "weekly_cap", until };
    }
  }

  // P188: a separate daily limit across all new families (first load under newFamilyDays old, or no
  // load yet). A card from a new family that would take today's new-family total over it waits in the
  // queue until the next ET day. Not sticky, like the site-wide limit.
  // P195: admin send-now on a new_family_cap card skips this one limit only (opts.skipNewFamilyCap).
  if (!age.older && !opts.skipNewFamilyCap) {
    const fresh = await db`
      SELECT COALESCE(SUM(rr.amount_cents), 0)::int AS cents,
             ((((now() AT TIME ZONE 'America/New_York')::date + 1)::timestamp) AT TIME ZONE 'America/New_York')::text AS next_day
      FROM reward_releases rr
      JOIN rewards r ON r.id = rr.reward_id
      WHERE rr.id <> ${release.id}::uuid
        AND rr.status <> 'canceled'
        AND rr.ordered_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
        AND NOT COALESCE((
          SELECT MIN(l.created_at) < now() - make_interval(days => ${PAYOUT_RULES.newFamilyDays})
          FROM ledger l WHERE l.household_id = r.household_id AND l.kind = 'load'
        ), false)
    `;
    const nf = fresh[0] as { cents: number; next_day: string };
    if (Number(nf.cents) + Number(release.amount_cents) > PAYOUT_RULES.newFamiliesDailyPayoutCapCents) {
      return { reason: "new_family_cap", until: nf.next_day };
    }
  }

  // P103: site-wide daily limit across all families. A card that would take today's
  // total over it waits until the next ET day (or an admin approves it). Not sticky
  // (Matt, P104): a smaller card that still fits under the limit goes through even
  // while a bigger one is queued.
  if (!opts.skipSiteCap) {
    const site = await db`
      SELECT COALESCE(SUM(rr.amount_cents), 0)::int AS cents,
             ((((now() AT TIME ZONE 'America/New_York')::date + 1)::timestamp) AT TIME ZONE 'America/New_York')::text AS next_day
      FROM reward_releases rr
      WHERE rr.id <> ${release.id}::uuid
        AND rr.status <> 'canceled'
        AND rr.ordered_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
    `;
    const s = site[0] as { cents: number; next_day: string };
    if (Number(s.cents) + Number(release.amount_cents) > PAYOUT_RULES.siteDailyPayoutCapCents) {
      return { reason: "site_cap", until: s.next_day };
    }
  }
  return null;
}

/**
 * Order a held gift card if the review, hold and cap allow it; otherwise leave it
 * held with the reason in identifier. Safe to call repeatedly: the row is claimed
 * (held -> ordering) before anything else happens.
 * onFailure "refund_shortfall" keeps the old releaseAwaitingFunds behaviour when
 * Tremendous fails right after a shortfall was covered.
 */
type OrderResult = "skipped" | "ordered" | "failed" | HoldReason;
type OrderOpts = { onFailure?: "failed" | "refund_shortfall"; shortfallCents?: number; skipSiteCap?: boolean; skipWeeklyCap?: boolean; skipNewFamilyCap?: boolean; retried?: boolean };

export async function tryOrderRelease(releaseId: string, opts: OrderOpts = {}): Promise<OrderResult> {
  const result = await tryOrderReleaseOnce(releaseId, opts);
  // P192: a freeze that landed while this card was 'ordering' skipped it. Now that the card has a
  // final state, run the freeze cancel pass again if the household is frozen.
  if (result === "ordered" || result === "failed" || result === "frozen") {
    try {
      const rows = await sql()`
        SELECT r.household_id::text AS household_id
        FROM reward_releases rr JOIN rewards r ON r.id = rr.reward_id
        JOIN households h ON h.id = r.household_id
        WHERE rr.id = ${releaseId}::uuid AND h.frozen_at IS NOT NULL
        LIMIT 1
      `;
      const frozenHousehold = (rows[0] as { household_id?: string } | undefined)?.household_id;
      if (frozenHousehold) await cancelIfFrozen(frozenHousehold);
    } catch (e) {
      console.error("freeze check after order failed", releaseId, e instanceof Error ? e.message : e);
    }
  }
  return result;
}

async function tryOrderReleaseOnce(releaseId: string, opts: OrderOpts = {}): Promise<OrderResult> {
  const db = sql();
  const claimed = await db`
    UPDATE reward_releases rr
    SET status = 'ordering'
    FROM rewards r
    WHERE rr.id = ${releaseId}::uuid AND rr.status = 'held' AND r.id = rr.reward_id
      AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
    RETURNING rr.id::text AS id, rr.reward_id::text AS reward_id, rr.child_id::text AS child_id,
              r.household_id::text AS household_id, r.criteria_json, r.cost_cents,
              COALESCE(rr.amount_cents, 0)::int AS amount_cents, rr.reviewed_at::text AS reviewed_at, rr.review_result
  `;
  const row = claimed[0] as
    | { id: string; reward_id: string; child_id: string; household_id: string; criteria_json: unknown; cost_cents: number; amount_cents: number; reviewed_at: string | null; review_result: string | null }
    | undefined;
  if (!row) return "skipped" as const;

  const json = typeof row.criteria_json === "string"
    ? JSON.parse(row.criteria_json || "{}")
    : (row.criteria_json as Record<string, unknown>) || {};
  const productId = json.tremendous_product_id as string | undefined;
  const amount = Number(json.tremendous_amount || 0) || Math.max(1, Number(row.cost_cents || 0) / 100 || 5);
  const amountCents = row.amount_cents || Math.round(amount * 100);
  // F1 belt: order exactly the amount that was recorded for the caps and the review, never a newer one.
  const orderAmount = amountCents / 100;

  const hold = await holdReason({ ...row, amount_cents: amountCents, product_id: productId ?? null }, { skipSiteCap: opts.skipSiteCap, skipWeeklyCap: opts.skipWeeklyCap, skipNewFamilyCap: opts.skipNewFamilyCap });
  if (hold) {
    if (hold.reason === "site_cap") await notifySitePause(row.id, amountCents);
    await db`
      UPDATE reward_releases
      SET status = 'held', identifier = ${hold.reason}, held_until = ${hold.until}::timestamptz, amount_cents = ${amountCents}
      WHERE id = ${row.id}::uuid AND status = 'ordering'
    `;
    return hold.reason;
  }
  if (!productId) {
    await db`UPDATE reward_releases SET status = 'failed', identifier = 'needs_product' WHERE id = ${row.id}::uuid`;
    return "failed" as const;
  }
  const recipient = await recipientForChild(row.child_id);
  if (!emailOk(recipient.email)) {
    await db`UPDATE reward_releases SET status = 'failed', identifier = 'needs_email' WHERE id = ${row.id}::uuid`;
    return "failed" as const;
  }
  // Mark the attempt before calling out, so the cap and the funds check count it
  // even if the process dies mid-order (reconcile then finds the order by external_id).
  await db`
    UPDATE reward_releases
    SET ordered_at = now(), amount_cents = ${amountCents}, identifier = '', held_until = NULL
    WHERE id = ${row.id}::uuid
  `;
  // M3: the checks above read the household's other cards before any of them had written its mark,
  // so several saves running at the same instant could each see "nothing ordered yet" and all
  // order, going past the daily cap or the funds. Now that this card's mark is written, check
  // again. A card that marks later always sees every earlier mark, so at most the ones that fit
  // go through. Cards that collide step back and are tried again once after a short random pause.
  const verify = await holdReason({ ...row, amount_cents: amountCents, product_id: productId ?? null }, { skipSiteCap: opts.skipSiteCap, skipWeeklyCap: opts.skipWeeklyCap, skipNewFamilyCap: opts.skipNewFamilyCap });
  if (verify) {
    if (verify.reason === "site_cap") await notifySitePause(row.id, amountCents);
    await db`
      UPDATE reward_releases
      SET status = 'held', identifier = ${verify.reason}, held_until = ${verify.until}::timestamptz, ordered_at = NULL
      WHERE id = ${row.id}::uuid AND status = 'ordering'
    `;
    // If the first check passed, another save collided with this one. Try once more after a short,
    // random pause so one of them goes first instead of both waiting for the next sweep.
    if (!opts.retried) {
      await new Promise((resolve) => setTimeout(resolve, 25 + Math.random() * 150));
      return tryOrderRelease(releaseId, { ...opts, retried: true });
    }
    return verify.reason;
  }
  let link: string | null = null;
  // P229: true when Tremendous may have the order but we could not confirm it (timeout, network or server error).
  let outcomeUnknown = false;
  try {
    link = await createTremendousLink({
      amount: orderAmount,
      productId,
      recipientName: recipient.name,
      recipientEmail: recipient.email,
      externalId: `reward-${row.reward_id}`
    });
  } catch (e) {
    if (e instanceof Error && e.name === "TremendousUnknownOutcome") outcomeUnknown = true;
    console.error("Tremendous threw", row.reward_id, e);
  }
  if (!link) link = await getTremendousOrderLink(`reward-${row.reward_id}`);
  if (link) {
    await db`UPDATE reward_releases SET status = 'pending', code = ${link} WHERE id = ${row.id}::uuid`;
    // P338: tell the parent the card is ready (once per card).
    await sendCardReadyEmail(row.id);
    return "ordered" as const;
  }
  if (outcomeUnknown) {
    // P229: the card may exist at Tremendous. No refund and no second order here: the card is left 'failed'
    // (retry-able). A parent retry and the dashboard check look the order up by external_id first, and a repeat
    // order with the same external_id returns the original order, so a stalled call can never make two cards.
    console.error("Tremendous order outcome unknown for reward", row.reward_id);
    await db`UPDATE reward_releases SET status = 'failed' WHERE id = ${row.id}::uuid`;
    return "failed" as const;
  }
  console.error("Tremendous order failed for reward", row.reward_id, productId, amount);
  const short = Number(opts.shortfallCents ?? 0);
  if (opts.onFailure === "refund_shortfall" && short > 0) {
    await db`UPDATE reward_releases SET status = 'awaiting_funds', ordered_at = NULL WHERE id = ${row.id}::uuid`;
    await db`UPDATE households SET pot_available_cents = pot_available_cents + ${short} WHERE id = ${row.household_id}::uuid`;
    await db`
      INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
      VALUES (${row.household_id}::uuid, 'adjust', ${short}, ${row.reward_id}::uuid, 'Refund shortfall after order failure')
    `;
    await db`UPDATE rewards SET shortfall_cents = ${short} WHERE id = ${row.reward_id}::uuid`;
  } else {
    await db`UPDATE reward_releases SET status = 'failed' WHERE id = ${row.id}::uuid`;
  }
  return "failed" as const;
}

/**
 * P103/P104: one admin email per ET day when the site-wide pause starts: this card is
 * queued and no other card is already queued for today's pause (held until tonight's
 * midnight). Cards still queued from earlier days don't count.
 */
async function notifySitePause(releaseId: string, amountCents: number) {
  try {
    const db = sql();
    const rows = await db`
      SELECT
        (SELECT count(*)::int FROM reward_releases
          WHERE status = 'held' AND identifier = 'site_cap' AND id <> ${releaseId}::uuid
            AND held_until > now()
            AND held_until <= ((((now() AT TIME ZONE 'America/New_York')::date + 1)::timestamp) AT TIME ZONE 'America/New_York')) AS queued
    `;
    const r = rows[0] as { queued: number };
    if (Number(r.queued) > 0) return;
    for (const to of payoutAdminEmails()) {
      await sendEmail({
        to,
        subject: "LitLoot: gift cards paused for today",
        text: `Gift cards ordered today across all families reached the $${(PAYOUT_RULES.siteDailyPayoutCapCents / 100).toFixed(0)} site-wide daily limit, so new gift cards are queued instead of sent.\nThe card that started the pause: $${(amountCents / 100).toFixed(2)} (release ${releaseId}).\nQueued cards send after midnight ET, or approve them one by one at /admin.`
      });
    }
  } catch (e) {
    console.error("site pause email failed", e);
  }
}

/** Re-check a household's held gift cards (funds cleared, new day, admin approval). */
export async function processHeldReleases(householdId: string) {
  const db = sql();
  const rows = (await db`
    SELECT rr.id::text AS id
    FROM reward_releases rr
    JOIN rewards r ON r.id = rr.reward_id
    WHERE r.household_id = ${householdId}::uuid
      AND rr.status = 'held'
      AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
      AND (rr.identifier NOT IN ('first_review', 'review') OR rr.reviewed_at IS NOT NULL)
      AND (rr.held_until IS NULL OR rr.held_until <= now())
    ORDER BY rr.created_at
    LIMIT 10
  `) as { id: string }[];
  for (const r of rows) {
    try {
      await tryOrderRelease(r.id);
    } catch (e) {
      console.error("held release check failed", r.id, e instanceof Error ? e.message : e);
    }
  }
}

export async function checkUnlocks(
  childId: string,
  bookId: string
): Promise<{ id: string; face_value: string }[]> {
  const db = sql();
  // A frozen household (dispute or fraud warning) earns no unlocks and spends nothing.
  if (await isChildHouseholdFrozen(childId)) return [];
  try {
    const hh = await db`SELECT household_id::text AS household_id FROM children WHERE id = ${childId}::uuid LIMIT 1`;
    const householdId = (hh[0] as { household_id?: string } | undefined)?.household_id;
    if (householdId) await processHeldReleases(householdId);
  } catch (e) {
    console.error("held release sweep failed", e instanceof Error ? e.message : e);
  }
  await ensurePageLog();
  const progress = await db`
    SELECT max_location, total_locations
    FROM progress
    WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
    LIMIT 1
  `;
  const row = progress[0] as
    | { max_location: number; total_locations: number }
    | undefined;
  if (!row) return [];

  const maxLoc = Number(row.max_location);
  const storedTotal = Number(row.total_locations);
  // Finish only against the server-counted length, not a client or spoofed total.
  const serverTotal = await ensureBookLocationCount(bookId);
  const finished = bookIsFinishedWithTolerance(maxLoc, serverTotal, storedTotal);

  // P186: streak days follow the family's time zone, the same zone page_log days are written in.
  const timeZone = await childTimeZone(childId);
  const today = dayIn(timeZone);

  const readRows = await db`
    SELECT book_id::text AS book_id, COALESCE(SUM(pages), 0)::int AS pages
    FROM page_log
    WHERE child_id = ${childId}::uuid
    GROUP BY book_id
  `;
  const readByBook = new Map<string, number>();
  let readAcross = 0;
  for (const entry of readRows as { book_id: string; pages: number }[]) {
    const pages = Number(entry.pages);
    readByBook.set(entry.book_id, pages);
    readAcross += pages;
  }
  const readThis = readByBook.get(bookId) ?? 0;

  const dayRows = await db`
    SELECT day::text AS day, book_id::text AS book_id, SUM(pages)::int AS pages
    FROM page_log
    WHERE child_id = ${childId}::uuid
    GROUP BY day, book_id
  `;
  const thisByDay = new Map<string, number>();
  const anyByDay = new Map<string, number>();
  for (const entry of dayRows as { day: string; book_id: string; pages: number }[]) {
    const pages = Number(entry.pages);
    anyByDay.set(entry.day, (anyByDay.get(entry.day) ?? 0) + pages);
    if (entry.book_id === bookId) thisByDay.set(entry.day, pages);
  }

  const rewards = await db`
    SELECT id, household_id, child_id, cost_cents, face_value, reward_type, criteria_type, scope, book_id, criteria_json, created_at::text AS created_at
    FROM rewards
    WHERE child_id = ${childId}::uuid
      AND status = 'active'
      AND criteria_type IN ('finish_book', 'total_pages', 'daily_streak')
      AND (book_id = ${bookId}::uuid OR scope = 'any')
    ORDER BY (criteria_json->>'pages')::int NULLS LAST, created_at
  `;

  const unlocked: { id: string; face_value: string }[] = [];

  for (const reward of rewards as RewardRow[]) {
    const { pages, days, mode } = criteriaOf(reward);
    const json = typeof reward.criteria_json === "string"
      ? JSON.parse(reward.criteria_json || "{}")
      : reward.criteria_json || {};
    // P170: a paid reward with a goal mode we do not know, or with no baseline for its mode,
    // never unlocks (a forged goal had no baseline and unlocked on the spot).
    const paidProblem = paidRewardProblem(reward, json);
    if (paidProblem) {
      console.warn("paid reward skipped", reward.id, paidProblem);
      continue;
    }
    const baseline = Number((json as { pages_at_create?: number }).pages_at_create ?? 0) || 0;
    const created = dayOfIn(timeZone, (reward as { created_at?: string }).created_at);
    let met = false;
    if (reward.criteria_type === "daily_streak") {
      const source = new Map<string, number>();
      const raw = reward.scope === "any" ? anyByDay : thisByDay;
      for (const [day, n] of raw) {
        if (!created || day >= created) source.set(day, n);
      }
      met = pages > 0 && days > 0 && streakEndingToday(source, today, pages) >= days;
    } else if (reward.scope === "any") {
      met = pages > 0 && Math.max(0, readAcross - baseline) >= pages;
    } else if (reward.criteria_type === "finish_book") {
      met = finished;
    } else if (mode === "read") {
      met = pages > 0 && Math.max(0, readThis - baseline) >= pages;
    } else {
      met = pages > 0 && maxLoc >= pages;
    }
    if (!met) continue;
    // P92: a paid reach/finish goal needs reading past where the kid was when the
    // reward was created, so earlier progress cannot unlock it on the spot.
    const locAtCreate = (json as { loc_at_create?: number }).loc_at_create;
    if (
      Number(reward.cost_cents) > 0 &&
      locAtCreate != null &&
      reward.scope !== "any" &&
      (reward.criteria_type === "finish_book" || (reward.criteria_type === "total_pages" && mode === "reach")) &&
      maxLoc <= Number(locAtCreate)
    ) {
      continue;
    }

    const note =
      reward.criteria_type === "daily_streak"
        ? "Daily-streak unlock"
        : reward.scope === "any"
          ? "Read-any-book unlock"
          : reward.criteria_type === "finish_book"
            ? "Finish-book unlock"
            : mode === "read"
              ? "Read-pages unlock"
              : "Reach-page unlock";
    const claimed = await spendAndUnlock(reward, note);
    if (claimed) {
      try {
        const parent = await db`
          SELECT u.email, (SELECT c.display_name FROM children c WHERE c.id = ${childId}::uuid) AS kid_name
          FROM users u
          JOIN households h ON h.parent_user_id = u.id
          WHERE h.id = ${reward.household_id}::uuid
          LIMIT 1
        `;
        const p0 = parent[0] as { email?: string; kid_name?: string | null } | undefined;
        const to = p0?.email;
        if (to) {
          // P338: name the kid and link the dashboard. The card itself is ordered next; a second email says when it
          // is ready.
          // P355: same one-line, invisible-character-free, 40-character name every other parent email already uses.
          const kid = noticeName(p0?.kid_name, NOTICE_NAME_MAX, "Your kid");
          await sendEmail({
            to,
            subject: `LitLoot: ${kid} unlocked a reward`,
            text: unlockEmailText({ kid, faceValue: claimed.face_value, rewardType: claimed.reward_type, dashboardUrl: PARENT_DASHBOARD_URL })
          });
        }
      } catch (e) {
        console.error("unlock email failed", e);
      }
    }
    if (!claimed) continue;
    await queueRelease(claimed, childId);
    // P599: display only, for the reader celebration. The stored name is unchanged.
    unlocked.push({ id: reward.id, face_value: rewardDisplayName(claimed.face_value, claimed.reward_type) });
  }
  if (unlocked.length > 0) {
    try {
      revalidatePath("/parent/reward/new");
      revalidatePath("/parent");
    } catch (err) {
      console.error("revalidatePath after unlock failed", err instanceof Error ? err.message : err);
    }
  }
  return unlocked;
}

/** Recheck every active reward for a household. Heals rewards that already met their goal. */
export async function recheckHousehold(householdId: string) {
  const db = sql();
  const kids = await db`
    SELECT id FROM children WHERE household_id = ${householdId}::uuid
  `;
  for (const kid of kids as { id: string }[]) {
    const books = await db`
      SELECT book_id FROM progress WHERE child_id = ${kid.id}::uuid
    `;
    for (const book of books as { book_id: string }[]) {
      await checkUnlocks(kid.id, book.book_id);
    }
  }
}

/** Spend newly available balance against shortfalls and create gift cards. */
export async function releaseAwaitingFunds(householdId: string) {
  const db = sql();
  if (await isHouseholdFrozen(householdId)) return;
  const waiting = await db`
    SELECT r.id, r.child_id, r.cost_cents, r.shortfall_cents, r.criteria_json, r.face_value,
           rr.id AS release_id
    FROM rewards r
    JOIN reward_releases rr ON rr.reward_id = r.id
    WHERE r.household_id = ${householdId}::uuid
      AND r.status = 'unlocked'
      AND r.shortfall_cents > 0
      AND rr.status = 'awaiting_funds'
      AND EXISTS (SELECT 1 FROM children oc WHERE oc.id = rr.child_id AND oc.household_id IS NOT NULL)
    ORDER BY r.unlocked_at ASC
  `;
  for (const row of waiting as {
    id: string;
    child_id: string;
    cost_cents: number;
    shortfall_cents: number;
    criteria_json: unknown;
    face_value: string;
    release_id: string;
  }[]) {
    const short = Number(row.shortfall_cents);
    const claimed = await db`
      UPDATE reward_releases
      SET status = 'ordering'
      WHERE id = ${row.release_id}::uuid AND status = 'awaiting_funds'
      RETURNING id
    `;
    if (!claimed[0]) continue;
    const debit = await db`
      UPDATE households
      SET pot_available_cents = pot_available_cents - ${short}
      WHERE id = ${householdId}::uuid AND pot_available_cents >= ${short}
      RETURNING id
    `;
    if (!debit[0]) {
      await db`
        UPDATE reward_releases SET status = 'awaiting_funds' WHERE id = ${row.release_id}::uuid
      `;
      continue;
    }
    await db`
      INSERT INTO ledger (household_id, kind, amount_cents, reward_id, note)
      VALUES (${householdId}::uuid, 'spend', ${short}, ${row.id}::uuid, 'Cover shortfall')
    `;
    await db`
      UPDATE rewards SET shortfall_cents = 0 WHERE id = ${row.id}::uuid
    `;
    // P91: covered, now held; tryOrderRelease applies the review, hold and cap.
    await db`
      UPDATE reward_releases SET status = 'held', identifier = 'checking'
      WHERE id = ${row.release_id}::uuid AND status = 'ordering'
    `;
    await tryOrderRelease(String(row.release_id), { onFailure: "refund_shortfall", shortfallCents: short });
  }
  await processHeldReleases(householdId);
}

// ---------------------------------------------------------------------------------------------
// P205/P206: DISPLAY ONLY. Nothing above this line uses anything below it, and nothing below writes.
// Which of a kid's active paid rewards would the unlock check above unlock right now if it were not
// for the daily paid-unlock limit? Used only to decide whether to show "this reward is waiting for the
// next New York day". It repeats the same tests as checkUnlocks (the goal itself, the P170 baseline
// test, the P92 "must read past where the kid was" test) so the message never shows for a reward the
// check would still refuse for another reason.
// ---------------------------------------------------------------------------------------------

export type UnlockCheckData = {
  /** Does this kid have a progress row for the book (the check only runs for a book with progress)? */
  progressBooks: Set<string>;
  maxLocByBook: Map<string, number>;
  storedTotalByBook: Map<string, number>;
  /** books.location_count where counted (the check uses the same cached count; null = not counted). */
  serverTotalByBook: Map<string, number | null>;
  readByBook: Map<string, number>;
  readAcross: number;
  thisByDay: Map<string, Map<string, number>>;
  anyByDay: Map<string, number>;
  timeZone: string;
};

export function rewardPassesUnlockCheckIgnoringDailyLimit(
  reward: RewardRow & { created_at?: string },
  d: UnlockCheckData
): boolean {
  let json: Record<string, unknown> = {};
  try {
    json = (typeof reward.criteria_json === "string" ? JSON.parse(reward.criteria_json || "{}") : reward.criteria_json) ?? {};
  } catch {
    return false;
  }
  if (paidRewardProblem(reward, json)) return false;
  const { pages, days, mode } = criteriaOf({ ...reward, criteria_json: json as RewardRow["criteria_json"] });
  const bookId = reward.book_id ?? "";
  // checkUnlocks only runs for a (kid, book) that has a progress row, and a book reward is only looked at
  // for its own book; an any-book reward is looked at when any book has progress.
  if (reward.scope === "any") {
    if (d.progressBooks.size === 0) return false;
  } else if (!d.progressBooks.has(bookId)) {
    return false;
  }
  const maxLoc = d.maxLocByBook.get(bookId) ?? 0;
  const baseline = Number((json as { pages_at_create?: number }).pages_at_create ?? 0) || 0;
  const created = dayOfIn(d.timeZone, reward.created_at);
  const today = dayIn(d.timeZone);
  let met = false;
  if (reward.criteria_type === "daily_streak") {
    const source = new Map<string, number>();
    const raw = reward.scope === "any" ? d.anyByDay : d.thisByDay.get(bookId) ?? new Map<string, number>();
    for (const [day, n] of raw) {
      if (!created || day >= created) source.set(day, n);
    }
    met = pages > 0 && days > 0 && streakEndingToday(source, today, pages) >= days;
  } else if (reward.scope === "any") {
    met = pages > 0 && Math.max(0, d.readAcross - baseline) >= pages;
  } else if (reward.criteria_type === "finish_book") {
    met = bookIsFinishedWithTolerance(maxLoc, d.serverTotalByBook.get(bookId) ?? null, d.storedTotalByBook.get(bookId) ?? 0);
  } else if (mode === "read") {
    met = pages > 0 && Math.max(0, (d.readByBook.get(bookId) ?? 0) - baseline) >= pages;
  } else {
    met = pages > 0 && maxLoc >= pages;
  }
  if (!met) return false;
  const locAtCreate = (json as { loc_at_create?: number }).loc_at_create;
  if (
    Number(reward.cost_cents) > 0 &&
    locAtCreate != null &&
    reward.scope !== "any" &&
    (reward.criteria_type === "finish_book" || (reward.criteria_type === "total_pages" && mode === "reach")) &&
    maxLoc <= Number(locAtCreate)
  ) {
    return false;
  }
  return true;
}

/** Ids of this kid's active paid rewards the unlock check would unlock now but for the daily limit. Read only;
 *  any failure gives an empty set (no message). */
export async function activePaidRewardsPassingCheck(childId: string): Promise<Set<string>> {
  const passing = new Set<string>();
  try {
    // a frozen household earns no unlocks at all (checkUnlocks returns first), so nothing is "waiting for the next day"
    if (await isChildHouseholdFrozen(childId)) return passing;
    const db = sql();
    const paidTypes = [...PAID_REWARD_TYPES] as string[];
    const rewards = (await db`
      SELECT id::text AS id, household_id::text AS household_id, child_id::text AS child_id, cost_cents, face_value, reward_type,
             criteria_type, scope, book_id::text AS book_id, criteria_json, created_at::text AS created_at
      FROM rewards
      WHERE child_id = ${childId}::uuid AND status = 'active'
        AND criteria_type IN ('finish_book', 'total_pages', 'daily_streak')
        AND (cost_cents > 0 OR reward_type = ANY(${paidTypes}::text[]))
    `) as (RewardRow & { created_at?: string })[];
    if (rewards.length === 0) return passing;
    const prog = (await db`
      SELECT p.book_id::text AS book_id, p.max_location, p.total_locations, b.location_count
      FROM progress p LEFT JOIN books b ON b.id = p.book_id
      WHERE p.child_id = ${childId}::uuid
    `) as { book_id: string; max_location: number; total_locations: number; location_count: number | null }[];
    const dayRows = (await db`
      SELECT day::text AS day, book_id::text AS book_id, SUM(pages)::int AS pages
      FROM page_log WHERE child_id = ${childId}::uuid GROUP BY day, book_id
    `) as { day: string; book_id: string; pages: number }[];
    const d: UnlockCheckData = {
      progressBooks: new Set(), maxLocByBook: new Map(), storedTotalByBook: new Map(), serverTotalByBook: new Map(),
      readByBook: new Map(), readAcross: 0, thisByDay: new Map(), anyByDay: new Map(), timeZone: await childTimeZone(childId)
    };
    for (const p of prog) {
      d.progressBooks.add(p.book_id);
      d.maxLocByBook.set(p.book_id, Number(p.max_location));
      d.storedTotalByBook.set(p.book_id, Number(p.total_locations));
      const c = Number(p.location_count);
      d.serverTotalByBook.set(p.book_id, Number.isFinite(c) && c > 0 ? Math.floor(c) : null);
    }
    for (const e of dayRows) {
      const n = Number(e.pages);
      d.readAcross += n;
      d.readByBook.set(e.book_id, (d.readByBook.get(e.book_id) ?? 0) + n);
      d.anyByDay.set(e.day, (d.anyByDay.get(e.day) ?? 0) + n);
      const m = d.thisByDay.get(e.book_id) ?? new Map<string, number>();
      m.set(e.day, n);
      d.thisByDay.set(e.book_id, m);
    }
    for (const r of rewards) if (rewardPassesUnlockCheckIgnoringDailyLimit(r, d)) passing.add(r.id);
  } catch {
    return new Set();
  }
  return passing;
}
