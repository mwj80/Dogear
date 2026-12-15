import { auth } from "@clerk/nextjs/server";
import { redirect, unstable_rethrow } from "next/navigation";
import Link from "next/link";
import { dismissNotice } from "@/app/kid/[childId]/join-actions";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { sql } from "@/lib/db";
import { ensurePageLog } from "@/lib/page-log";
import { ensureSchema } from "@/lib/ensure-schema";
import { reconcileHouseholdReleases } from "@/lib/reconcile-releases";
import { activePaidRewardsPassingCheck, processHeldReleases } from "@/lib/check-unlocks";
import { isHouseholdFrozen } from "@/lib/fraud";
import { PAYOUT_RULES, usableForRewardsText } from "@/lib/payout-rules";
import CopyCode from "@/app/copy-code";
import { retryRelease } from "./retry-release";
import { returnReleaseToBalance } from "./return-release";
import { RETURN_CREDIT_NOTE } from "@/lib/return-failed-card";
import { isUuid } from "@/lib/ids";
import { chooseFailedCard } from "./choose-failed-card";
import { failedCardChoices } from "@/lib/failed-card-choice";
import { restoreRewardUsed } from "./kid/actions";
import { FundsBanner } from "./funds-banner";
import { FrozenNotice } from "./frozen-notice";
import { ParentHeader } from "./header";
import { isAdmin } from "@/lib/admin";
import { dayIn, dayOfIn, etDay } from "@/lib/today";
import { paidUnlocksToday, parentDailyLimitMessage, waitingOnDailyLimit } from "@/lib/daily-unlock-wait";
import { householdTimeZones, timeZoneChangeDateLabel, timeZoneLockedUntil } from "@/lib/family-time-zone";
import { TimeZoneNotice } from "./time-zone-notice";
import { countText, dailyGoalPages } from "@/lib/goal-pages";
import { moneyText } from "@/lib/book-pricing";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { PriorityAlerts, missingBookAlerts, bookAlert, type Alert } from "./priority-alerts";
import { shownError } from "@/lib/form-error";
import { clearingFunds, clearingLine, clearingParts, type ClearingFunds } from "@/lib/clearing-funds";
import { dueLabel } from "@/lib/due-label";
import { criteriaLabel, decodeEscapes } from "@/lib/reward-text";

export const metadata = { title: "Parent" };


// P180: the cards a parent may pick for a reward that unlocked without one (same price as charged).
function cardChoicesFor(release: {
  status: string;
  identifier: string;
  reward_type?: string;
  has_product?: boolean;
  cost_cents?: number;
  shortfall_cents?: number;
  amount_cents?: number;
  spent_cents?: number | null;
  adjusted_cents?: number | null;
  gift_multiplier?: string | number | null;
}) {
  if (release.status !== "failed" || release.identifier !== "needs_product" || release.spent_cents == null) return [];
  return failedCardChoices({
    rewardType: release.reward_type ?? "",
    hasProduct: !!release.has_product,
    costCents: Number(release.cost_cents ?? 0),
    spentCents: Number(release.spent_cents ?? 0),
    adjustedCents: Number(release.adjusted_cents ?? 0),
    shortfallCents: Number(release.shortfall_cents ?? 0),
    amountCents: Number(release.amount_cents ?? 0),
    giftMultiplier: Number(release.gift_multiplier ?? 1)
  });
}

function lastSevenDays(timeZone: string) {
  return Array.from({ length: 7 }, (_, i) => dayIn(timeZone, i - 6));
}

const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

function money(cents: number) {
  return moneyText(cents);
}

// P438: matches the CopyCode button labels (a link starts with http:// or https://). Only releases that show the button count.
function copyHelpText(releases: { code?: string | null; status: string }[]) {
  const shown = releases.filter((r) => r.code && !["held", "ordering", "awaiting_funds", "failed"].includes(r.status));
  const links = shown.some((r) => /^https?:\/\//i.test(String(r.code)));
  const codes = shown.some((r) => !/^https?:\/\//i.test(String(r.code)));
  if (links && !codes) return "Copy Link copies the link. Open opens the gift-card page.";
  if (codes && !links) return "Copy Code copies the code.";
  return "Copy Link copies the link and Copy Code copies the code. Open opens the gift-card page when there is a link.";
}

// P469 (Matt, Dec 14): friendly reward status labels instead of the raw status words.
function rewardStatusLabel(status: string) {
  if (status === "active") return "Waiting";
  if (status === "unlocked") return "Unlocked";
  const words = String(status ?? "").replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "";
}

export default async function ParentPage({
  searchParams
}: {
  searchParams: Promise<{ funds?: string; error?: string; es?: string; updated?: string; returned?: string; added?: string; tz?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  void params.updated;
  let fundsAdded = 0; // P207: set below from this family's own recorded load; never read from the URL
  let fundsUsableText: string | null = null; // P529: when that load can pay for gift cards, if it is still waiting
  let returnedCents: number | null = null; // P342: from this family's own ledger row for the returned card; never from the URL
  const formError = shownError(params.error, params.es);

  const { email, verified } = await clerkIdentity();

  let household: {
    household_id: string;
    pot_available_cents: number;
  } | null = null;
  let kids: { id: string; display_name: string; daily_goal_pages: number; username?: string | null }[] = [];
  let rewards: {
    id: string;
    face_value: string;
    reward_type: string;
    status: string;
    cost_cents: number;
    shortfall_cents: number;
    display_name: string;
    title: string | null;
    child_id: string;
    criteria_type: string;
    scope: string;
    pages: number | null;
    days: number | null;
    mode: string | null;
    unlocked_at: string | null;
  }[] = [];
  // P205: rewards the unlock check would unlock but for the daily paid-unlock limit (display only)
  let waitingOnLimit = new Set<string>();
  let progress: {
    child_id: string;
    book_id: string;
    title: string;
    max_location: number;
    total_locations: number;
    updated_at: string;
  }[] = [];
  let log: { child_id: string; day: string; pages: number }[] = [];
  let classes: {
    child_id: string;
    class_id: string;
    class_name: string;
    title: string;
    book_id: string;
    book_title: string;
    criteria_type: string;
    pages: number | null;
    due_date: string | null;
    max_location: number;
    total_locations: number;
  }[] = [];
  let enrolledClasses: { child_id: string; class_id: string; class_name: string }[] = [];
  let dueToday = etDay();
  // P186: reading days on this page follow the family's time zone (America/New_York until saved).
  let familyZones: string[] = [];
  let familyZone = "America/New_York";
  let zoneChangeDate: string | null = null; // P204: set while a family time zone change is locked (30 days)
  let dbError: string | null = null;
  let parentName: string | null = null;
  let recentUnlocks: { id: string; face_value: string; display_name: string; unlocked_at: string; cost_cents: number; has_release: boolean }[] = [];
  let usedRewards: { id: string; face_value: string; display_name: string; unlocked_at: string; used_at: string | null; code: string | null }[] = [];
  let releases: {
    id: string;
    display_name: string;
    provider: string;
    identifier: string;
    face_value: string;
    status: string;
    code: string | null;
    held_until?: string | null;
    reward_type?: string;
    has_product?: boolean;
    cost_cents?: number;
    shortfall_cents?: number;
    amount_cents?: number;
    spent_cents?: number | null;
    adjusted_cents?: number | null;
    gift_multiplier?: string | number | null;
    return_cents?: number | null;
  }[] = [];

  try {
    household = await ensureHousehold({ clerkUserId: userId, email, verified });
    try {
      await reconcileHouseholdReleases(household.household_id);
    } catch (err) {
      console.error("reconcile releases failed", err instanceof Error ? err.message : err);
    }
    try {
      await processHeldReleases(household.household_id);
    } catch (err) {
      console.error("held releases check failed", err instanceof Error ? err.message : err);
    }
    await ensurePageLog();
    await ensureSchema();
    const db = sql();
    try {
      const nameRow = await db`SELECT display_name FROM users WHERE clerk_user_id = ${userId} LIMIT 1`;
      parentName = (nameRow[0] as { display_name: string | null } | undefined)?.display_name ?? null;
    } catch {}
    // P207: ?funds=<Stripe checkout session id>. The amount comes from this family's own ledger row for that
    // session, so a made-up link cannot say money was added. Anything else (old numeric links, other families'
    // sessions, unknown ids) shows nothing.
    const fundsSession = String(params.funds ?? "");
    if (/^cs_(?:test|live)_[A-Za-z0-9]{10,200}$/.test(fundsSession)) {
      try {
        const loaded = (await db`
          SELECT amount_cents,
                 CASE WHEN available_at > now() AND load_review IS DISTINCT FROM 'pending'
                      THEN to_char(available_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END AS usable_at,
                 (load_review = 'pending') AS in_review
          FROM ledger
          WHERE household_id = ${household.household_id}::uuid AND kind = 'load' AND stripe_session_id = ${fundsSession}
          LIMIT 1
        `) as { amount_cents: number; usable_at: string | null; in_review?: boolean | null }[];
        fundsAdded = Math.max(0, Number(loaded[0]?.amount_cents ?? 0));
        fundsUsableText = fundsAdded > 0 && loaded[0]?.usable_at ? usableForRewardsText(loaded[0].usable_at) : null;
        // P546 (Matt, Dec 15): display only. A large payment waiting for LitLoot's review (load_review = 'pending',
        // set when it was recorded) said nothing about the wait; it now says so. No money rule reads this.
        if (fundsAdded > 0 && loaded[0]?.in_review === true) {
          fundsUsableText = "This payment is larger than usual, so LitLoot gives it a quick check first. Gift cards it pays for send once it's approved.";
        }
      } catch {
        fundsAdded = 0;
      }
    }
    familyZones = await householdTimeZones(household.household_id);
    const lockedUntil = await timeZoneLockedUntil(household.household_id);
    zoneChangeDate = lockedUntil ? timeZoneChangeDateLabel(lockedUntil) : null;
    familyZone = familyZones[0] ?? familyZone;
    dueToday = dayIn(familyZone);
    kids = (await db`
      SELECT id, display_name, daily_goal_pages, COALESCE(can_self_purchase, false) AS can_self_purchase, username
      FROM children
      WHERE household_id = ${household.household_id}::uuid
      ORDER BY created_at
    `) as { id: string; display_name: string; daily_goal_pages: number; username: string | null }[];
    rewards = (await db`
      SELECT r.id, r.face_value, r.reward_type, r.status, r.cost_cents,
             r.shortfall_cents, r.child_id, r.criteria_type, r.scope,
             (r.criteria_json->>'pages')::int AS pages,
             (r.criteria_json->>'days')::int AS days,
             r.criteria_json->>'mode' AS mode, r.unlocked_at::text AS unlocked_at,
             c.display_name, b.title
      FROM rewards r
      JOIN children c ON c.id = r.child_id
      LEFT JOIN books b ON b.id = r.book_id
      WHERE r.household_id = ${household.household_id}::uuid
      ORDER BY r.created_at DESC
    `) as typeof rewards;
    // P205: a kid who already unlocked the daily maximum of paid rewards today (New York day) has any other
    // paid reward that is otherwise ready waiting for the next day. Only kids at the limit are looked at.
    try {
      for (const kid of kids) {
        const mine = rewards.filter((r) => r.child_id === kid.id);
        if (paidUnlocksToday(mine) > 0 && mine.some((r) => r.status === "active")) {
          const ok = await activePaidRewardsPassingCheck(kid.id);
          for (const r of mine) if (ok.has(r.id) && waitingOnDailyLimit(r, true, paidUnlocksToday(mine))) waitingOnLimit.add(r.id);
        }
      }
    } catch {
      waitingOnLimit = new Set<string>();
    }
    progress = (await db`
      SELECT p.child_id, p.book_id::text AS book_id, b.title,
             p.max_location,
             COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations,
             p.updated_at
      FROM progress p
      JOIN children c ON c.id = p.child_id
      JOIN books b ON b.id = p.book_id
      WHERE c.household_id = ${household.household_id}::uuid
      ORDER BY p.updated_at DESC
    `) as typeof progress;
    log = (await db`
      SELECT pl.child_id, pl.day::text AS day, SUM(pl.pages)::int AS pages
      FROM page_log pl
      JOIN children c ON c.id = pl.child_id
      WHERE c.household_id = ${household.household_id}::uuid
        AND pl.day >= ${dayIn(familyZone, -6)}::date
      GROUP BY pl.child_id, pl.day
    `) as typeof log;
    classes = (await db`
      SELECT e.child_id::text AS child_id, cl.id::text AS class_id, cl.name AS class_name, a.title,
             a.book_id::text AS book_id,
             b.title AS book_title, a.criteria_type,
             (a.criteria_json->>'pages')::int AS pages,
             a.due_date::text AS due_date,
             COALESCE(p.max_location, 0) AS max_location,
             COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations
      FROM enrollments e
      JOIN classes cl ON cl.id = e.class_id
      JOIN children c ON c.id = e.child_id
      JOIN assignments a ON a.class_id = cl.id
      JOIN books b ON b.id = a.book_id
      LEFT JOIN progress p ON p.child_id = e.child_id AND p.book_id = a.book_id
      WHERE c.household_id = ${household.household_id}::uuid
      ORDER BY a.due_date NULLS LAST, a.created_at
    `) as typeof classes;
    // P440: a class a kid is in that has no assignments yet was missing from the dashboard's Classes list
    // (only classes with assignments were listed), the same gap P425 closed on the parent kid page.
    enrolledClasses = (await db`
      SELECT e.child_id::text AS child_id, cl.id::text AS class_id, cl.name AS class_name
      FROM enrollments e
      JOIN classes cl ON cl.id = e.class_id
      JOIN children c ON c.id = e.child_id
      WHERE c.household_id = ${household.household_id}::uuid
      ORDER BY cl.name, cl.id
    `) as typeof enrolledClasses;
    recentUnlocks = (await db`
      SELECT r.id::text AS id, r.face_value, c.display_name, r.unlocked_at::text AS unlocked_at,
             r.cost_cents, EXISTS (SELECT 1 FROM reward_releases rr WHERE rr.reward_id = r.id) AS has_release
      FROM rewards r
      JOIN children c ON c.id = r.child_id
      WHERE r.household_id = ${household.household_id}::uuid
        AND r.status = 'unlocked'
        AND r.used_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM reward_releases rr WHERE rr.reward_id = r.id AND rr.status = 'sent')
        AND r.unlocked_at >= ((now() AT TIME ZONE 'America/New_York')::date - 7) AT TIME ZONE 'America/New_York'
      ORDER BY r.unlocked_at DESC
      LIMIT 8
    `) as typeof recentUnlocks;
    usedRewards = (await db`
      SELECT r.id::text AS id, r.face_value, c.display_name,
             r.unlocked_at::text AS unlocked_at, r.used_at::text AS used_at, rr.code
      FROM rewards r
      JOIN children c ON c.id = r.child_id
      LEFT JOIN reward_releases rr ON rr.reward_id = r.id
      WHERE r.household_id = ${household.household_id}::uuid
        AND r.status = 'unlocked'
        AND (r.used_at IS NOT NULL OR rr.status = 'sent')
      ORDER BY COALESCE(r.used_at, rr.sent_at, r.unlocked_at) DESC
    `) as typeof usedRewards;
    // P342: "$X returned to your balance" after Return to balance. The amount is this family's own credit row for that card.
    const returnedRelease = String(params.returned ?? "");
    if (isUuid(returnedRelease)) {
      try {
        const back = (await db`
          SELECT COALESCE(SUM(l.amount_cents), 0)::int AS cents, count(l.id)::int AS n
          FROM reward_releases rr
          JOIN children c ON c.id = rr.child_id
          JOIN ledger l ON l.reward_id = rr.reward_id AND l.kind = 'adjust' AND l.note = ${RETURN_CREDIT_NOTE}
          WHERE rr.id = ${returnedRelease}::uuid AND c.household_id = ${household.household_id}::uuid
            AND rr.status = 'canceled' AND rr.review_result = 'returned'
        `) as { cents: number; n: number }[];
        returnedCents = back[0] && Number(back[0].n) > 0 ? Math.max(0, Number(back[0].cents)) : null;
      } catch {
        returnedCents = null;
      }
    }
    releases = (await db`
      SELECT rr.id::text AS id, c.display_name, rr.provider, rr.identifier,
             rr.face_value, rr.status, rr.code, rr.held_until::text AS held_until,
             r.reward_type, (r.criteria_json->>'tremendous_product_id') IS NOT NULL AS has_product,
             r.cost_cents, COALESCE(r.shortfall_cents, 0)::int AS shortfall_cents,
             COALESCE(rr.amount_cents, 0)::int AS amount_cents,
             CASE WHEN rr.status = 'failed' AND rr.identifier = 'needs_product' AND r.status = 'unlocked' AND rr.code IS NULL AND rr.ordered_at IS NULL THEN
               (SELECT COALESCE(SUM(l.amount_cents), 0)::int FROM ledger l WHERE l.reward_id = r.id AND l.kind = 'spend') END AS spent_cents,
             CASE WHEN rr.status = 'failed' AND rr.identifier = 'needs_product' THEN
               (SELECT COALESCE(SUM(l.amount_cents), 0)::int FROM ledger l WHERE l.reward_id = r.id AND l.kind = 'adjust') END AS adjusted_cents,
             CASE WHEN rr.status = 'failed' AND rr.identifier = 'needs_product' THEN (SELECT gift_multiplier FROM admin_rates LIMIT 1) END AS gift_multiplier,
             -- P342: what "Return to balance" would give back (creditBack's sum: spends net of shortfall covers already returned).
             CASE WHEN rr.status = 'failed' AND (rr.code IS NULL OR rr.code = '') AND rr.identifier IS DISTINCT FROM 'needs_product' THEN
               (SELECT (COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'spend'), 0)
                        - COALESCE(SUM(l.amount_cents) FILTER (WHERE l.kind = 'adjust' AND l.note = 'Refund shortfall after order failure'), 0))::int
                FROM ledger l WHERE l.reward_id = rr.reward_id) END AS return_cents
      FROM reward_releases rr
      JOIN children c ON c.id = rr.child_id
      LEFT JOIN rewards r ON r.id = rr.reward_id
      WHERE c.household_id = ${household.household_id}::uuid
        AND rr.status IN ('pending', 'unmatched', 'failed', 'awaiting_funds', 'ordering', 'held')
        -- P473 (Matt, Dec 14): an old 'unmatched' card with a code whose reward was marked Reward used is hidden
        -- from this list, like a used pending card (which becomes 'sent' and drops out). Display only.
        AND NOT (rr.status = 'unmatched' AND r.used_at IS NOT NULL)
      ORDER BY rr.created_at DESC
    `) as typeof releases;
  } catch (err) {
    unstable_rethrow(err);
    // Log the details for us; show families a generic message only.
    console.error("parent page data load failed", err instanceof Error ? err.message : err);
    dbError = "Database error";
  }

  const availableCents = household ? Number(household.pot_available_cents) : 0;
  const allocatedCents = rewards
    .filter((r) => r.status === "active")
    .reduce((n, r) => n + Number(r.cost_cents), 0);
  let notices: { id: string; message: string }[] = [];
  if (household) {
    try {
      const db2 = sql();
      notices = (await db2`
        SELECT id::text AS id, message
        FROM parent_notices
        WHERE household_id = ${household.household_id}::uuid AND dismissed = false
        ORDER BY created_at DESC
        LIMIT 5
      `) as { id: string; message: string }[];
    } catch {
      notices = [];
    }
  }

  const remainingCents = availableCents - allocatedCents;
  const overdrawn = remainingCents < 0;
  // P535: display only. Money still clearing (P529 hold) or under review cannot pay for gift cards yet; say how much.
  let clearing: ClearingFunds | null = null;
  if (household && !dbError) {
    try {
      clearing = await clearingFunds(household.household_id);
    } catch {
      clearing = null;
    }
  }
  const clearingText = clearing ? clearingLine(availableCents, clearing) : null;
  const parts = clearing ? clearingParts(availableCents, clearing) : null;
  const leftNotYetCents = parts ? Math.min(Math.max(0, remainingCents), parts.notYet) : 0;
  const leftNotYetWord = parts && parts.review > 0 ? "not usable yet" : "still clearing";
  const alerts: Alert[] = [];
  if (household && !dbError) {
    let missing: Awaited<ReturnType<typeof missingBookAlerts>> = [];
    try {
      missing = await missingBookAlerts(household.household_id);
    } catch {
      missing = [];
    }
    const bookAlerts = missing.map((row) => bookAlert(row, dueToday, availableCents, "/parent"));
    bookAlerts.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.text.localeCompare(b.text));
    alerts.push(...bookAlerts);
    for (const release of releases) {
      if (release.status === "awaiting_funds") {
        alerts.push({
          id: `funds-${release.id}`,
          text: `${release.display_name}'s ${decodeEscapes(release.face_value)} reward is unlocked but waiting for funds.`,
          href: "/parent/funds",
          linkLabel: "Add funds"
        });
      }
    }
    for (const release of releases) {
      if (release.status !== "failed") continue;
      const reason =
        release.identifier === "needs_product"
          ? cardChoicesFor(release).length > 0
            ? "pick the gift card to send"
            : "unlocked without a gift card; email admin@litloot.net"
          : release.identifier === "product_chosen"
            ? "gift card chosen; press Retry to create it"
          : release.identifier === "needs_email"
            ? "needs a parent email"
            : "couldn't be created; retry it or return it to your balance";
      alerts.push({
        id: `failed-${release.id}`,
        text: `${release.display_name}'s ${decodeEscapes(release.face_value)} reward: ${reason}.`,
        href: "#reward-releases",
        linkLabel: "See below"
      });
    }
    if (overdrawn) {
      alerts.push({
        id: "overdrawn",
        text: `Waiting rewards are promised ${money(Math.abs(remainingCents))} more than your available balance. A reward may unlock short.`,
        href: "/parent/funds",
        linkLabel: "Add funds"
      });
    }
  }
  const days = lastSevenDays(familyZone);

  const admin = await isAdmin();
  const frozen = household ? await isHouseholdFrozen(household.household_id) : false;

  // P460: a book added from this page's Needs attention alert returns here with ?added=<book id>;
  // show the same confirmation the shop shows. The title comes from this family's own shelf, never from the URL.
  let addedTitle: string | null = null;
  let showAdded = false;
  if (household && isUuid(String(params.added ?? ""))) {
    showAdded = true;
    try {
      const addedRows = (await sql()`
        SELECT b.title FROM books b
        WHERE b.id = ${String(params.added)}::uuid
          AND EXISTS (SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
                      WHERE kb.book_id = b.id AND c.household_id = ${household.household_id}::uuid)
        LIMIT 1
      `) as { title: string }[];
      if (addedRows[0]) addedTitle = String(addedRows[0].title ?? "").trim() || null;
    } catch {
      // lookup failed: the generic message below
    }
  }

  return (
    <main>
      <ParentHeader admin={admin} />
      <h1>{parentName ? `Hi, ${parentName}` : "Parent dashboard"}</h1>
      {frozen && <FrozenNotice />}
      {notices.length > 0 && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          {notices.map((n) => (
            <div key={n.id} style={{ marginBottom: "0.4rem" }}>
              <p className="unlocked" role="status">{n.message}</p>
              <form action={dismissNotice}>
                <input type="hidden" name="notice_id" value={n.id} />
                <button type="submit" className="btn secondary btn-sm">
                  Dismiss
                </button>
              </form>
            </div>
          ))}
        </div>
      )}
      <FundsBanner cents={fundsAdded} held={frozen} usableText={fundsUsableText} />
      {returnedCents != null && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status" style={{ margin: 0 }}>{money(returnedCents)} returned to your balance. The gift card was canceled.</p>
        </div>
      )}
      {/* P462 (Matt, Dec 14): confirmation after saving the family time zone. */}
      {!formError && params.tz === "saved" && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status" style={{ margin: 0 }}>Time zone saved.</p>
        </div>
      )}
      <TimeZoneNotice zones={familyZones} changeAllowedOn={zoneChangeDate} />
      {formError && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">{formError}</p>
        </div>
      )}
      {/* P460: confirmation after adding a book from the Needs attention alert (same wording as the shop). */}
      {showAdded && (
        <div className="warning" role="status" style={{ borderColor: "#2e7d32", color: "#2e7d32" }}>
          {addedTitle
            ? <>Added {addedTitle} to your family library. All your kids can read it.</>
            : <>Book added to your family library.</>}
        </div>
      )}
      <PriorityAlerts alerts={alerts} />
      {kids.some((k) => !k.username) && (
        <div className="card" style={{ borderColor: "#f9a825" }}>
          <p style={{ margin: 0 }}>
            <strong>Pick usernames for your kids.</strong> Kids now sign in with a username and PIN.{" "}
            <Link href="/parent/kid/new">Pick usernames</Link>
          </p>
        </div>
      )}
      {!dbError && !(kids.length > 0 && (availableCents > 0 || allocatedCents > 0) && rewards.length > 0) && (
        <div className="card">
          <h2>Get started</h2>
          {kids.length > 0 ? (
            <p className="unlocked">Done — Add your first kid</p>
          ) : (
            <p><Link href="/parent/kid/new" className="btn btn-lg">Add your first kid</Link></p>
          )}
          {(availableCents > 0 || allocatedCents > 0) ? (
            <p className="unlocked">Done — Add funds</p>
          ) : (
            <p><Link href="/parent/funds" className={kids.length === 0 ? "btn secondary" : "btn btn-lg"}>Add funds</Link></p>
          )}
          {rewards.length > 0 ? (
            <p className="unlocked">Done — Set a reward</p>
          ) : kids.length === 0 ? (
            <p className="muted">Set a reward — add a kid first.</p>
          ) : (
            <p><Link href="/parent/reward/new" className={availableCents > 0 || allocatedCents > 0 ? "btn btn-lg" : "btn secondary"}>Set a reward</Link></p>
          )}
        </div>
      )}
      {!dbError && (releases.length > 0 || usedRewards.length > 0 || recentUnlocks.length > 0) && (
        <div className="card" id="reward-releases" style={{ borderColor: "#d32f2f" }}>
          <h2>Rewards</h2>
          {releases.length > 0 && (
            <>
              {/* P438 (Matt, Dec 13): the help text names the button as the button labels itself: "Copy Link" for a link, "Copy Code" for a code. */}
              <p className="muted">{copyHelpText(releases)}</p>
              <ul className="reward-list">
                {releases.map((release) => (
                  <li key={release.id}>
                    {release.display_name}
                    {" · "}
                    {decodeEscapes(release.face_value)}
                    {" · "}
                    {release.provider === "roblox" || release.provider === "clash_royale" ? "Gift card" : "Gift card"}
                    {" · "}
                    <span style={{ textTransform: "capitalize" }}>{release.status === "pending" || (release.status === "unmatched" && !!release.code) ? "Ready" : release.status === "held" ? "On hold" : release.status.replace(/_/g, " ")}</span>
                    {release.status === "held" ? (
                      <>
                        {" · "}
                        <span className="muted">
                          {release.identifier === "first_review"
                            ? "Your family's first gift card gets a quick check by LitLoot before it's sent."
                            : release.identifier === "clearing"
                              ? `New funds are clearing${release.held_until ? `; it sends after ${new Date(release.held_until).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : ""}.`
                              : release.identifier === "daily_cap"
                                ? `Daily gift card limit (${`$${(PAYOUT_RULES.dailyPayoutCapCents / 100).toFixed(0)}`}) reached; it sends tomorrow.`
                                : release.identifier === "review"
                                  ? Number(release.amount_cents ?? 0) > 0 && Number(release.amount_cents) < PAYOUT_RULES.reviewAtOrAboveCents
                                    ? `Gift cards get a quick check by LitLoot before they're sent: every card during a family's first ${PAYOUT_RULES.newFamilyDays} days, and Visa cards during the first ${PAYOUT_RULES.visaReviewUntilFamilyDays} days.`
                                    : `Gift cards of ${`$${(PAYOUT_RULES.reviewAtOrAboveCents / 100).toFixed(0)}`} or more get a quick check by LitLoot before they're sent.`
                                  : release.identifier === "weekly_cap"
                                    ? `Weekly gift card limit reached; it sends${release.held_until ? ` after ${new Date(release.held_until).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : " later"}.`
                                  : release.identifier === "load_review"
                                    ? "Your latest balance load is larger than usual and gets a quick check by LitLoot first; the card sends once it's approved."
                                  : release.identifier === "new_family_cap"
                                    ? "LitLoot limits gift cards for new families each day; it sends tomorrow."
                                  : release.identifier === "site_cap"
                                    ? "LitLoot has sent a lot of gift cards today; it sends tomorrow."
                                    : "Being checked before it's sent."}
                        </span>
                      </>
                    ) : release.status === "ordering" ? (
                      <>
                        {" · "}
                        <span className="muted">Still creating the gift card.</span>
                      </>
                    ) : release.status === "awaiting_funds" ? (
                      <>
                        {" · "}
                        <span className="muted">Reward unlocked — needs more funds. Add funds to release the gift card.</span>
                      </>
                    ) : release.status === "failed" ? (
                      <>
                        {" · "}
                        <span className="muted">
                          {release.identifier === "needs_product"
                            ? cardChoicesFor(release).length > 0
                              ? "This reward unlocked without a gift card choice. Pick the card to send; it costs what was already charged."
                              : "This reward unlocked without a gift card choice, and an unlocked reward can't be edited. Email admin@litloot.net and we'll sort it out."
                            : release.identifier === "product_chosen"
                              ? "Gift card chosen. Press Retry to create it."
                            : release.identifier === "needs_email"
                              ? "A parent email is needed before the gift card can be created."
                              : "Gift card couldn't be created, retry"}
                        </span>
                        {" "}
                        {release.identifier === "needs_product" ? (
                          cardChoicesFor(release).length > 0 ? (
                            <form action={chooseFailedCard.bind(null, release.id)} style={{ display: "inline" }}>
                              <select name="curated_id" aria-label="Gift card" defaultValue={cardChoicesFor(release)[0].id}>
                                {cardChoicesFor(release).map((o) => (
                                  <option key={o.id} value={o.id}>{o.label}</option>
                                ))}
                              </select>
                              {" "}
                              <button type="submit" className="btn btn-sm">Choose card</button>
                            </form>
                          ) : null
                        ) : (
                          <>
                            <form action={retryRelease.bind(null, release.id)} style={{ display: "inline" }}>
                              <button type="submit" className="btn btn-sm">Retry</button>
                            </form>
                            {/* P342: give up on this card and get its cost back; a confirm step first. */}
                            {!release.code && release.return_cents != null && (
                              <details style={{ display: "inline-block", marginLeft: "0.4rem", verticalAlign: "top" }}>
                                <summary className="btn secondary btn-sm">Return to balance</summary>
                                <form action={returnReleaseToBalance.bind(null, release.id)} style={{ marginTop: "0.35rem" }}>
                                  <span className="muted">
                                    Cancel this gift card and put {money(Math.max(0, Number(release.return_cents)))} back in your balance? This can&apos;t be undone.
                                  </span>
                                  {" "}
                                  <button type="submit" className="btn btn-sm">Yes, return {money(Math.max(0, Number(release.return_cents)))}</button>
                                </form>
                              </details>
                            )}
                          </>
                        )}
                      </>
                    ) : release.code ? (
                      <>
                        {" · "}
                        <CopyCode code={release.code} />
                        {(release.status === "pending" || release.status === "unmatched") && (
                          <form action="/parent/reward-used" method="post" style={{ display: "inline", marginLeft: "0.4rem" }}>
                            <input type="hidden" name="release_id" value={release.id} />
                            <button type="submit" className="btn secondary btn-sm">Reward used</button>
                          </form>
                        )}
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          )}
          {recentUnlocks.length > 0 && (
            <>
              <p className="unlocked" style={{ margin: "0.6rem 0 0.35rem" }}>Recent unlocks</p>
              <ul className="reward-list">
                {recentUnlocks.map((item) => (
                  <li key={item.id} className="unlocked">
                    {item.display_name} unlocked {decodeEscapes(item.face_value)}
                    {" · "}
                    {dayOfIn(familyZone, item.unlocked_at)}
                    {item.cost_cents === 0 && !item.has_release && (
                      <form action="/parent/reward-used" method="post" style={{ display: "inline", marginLeft: "0.4rem" }}>
                        <input type="hidden" name="reward_id" value={item.id} />
                        <button type="submit" className="btn secondary btn-sm">Reward used</button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {usedRewards.length > 0 && (
            <details>
              <summary>Used rewards ({usedRewards.length})</summary>
              <ul className="reward-list">
                {usedRewards.map((item) => (
                  <li key={item.id}>
                    {item.display_name} · {decodeEscapes(item.face_value)}
                    {" · unlocked "}{dayOfIn(familyZone, item.unlocked_at)}
                    {item.used_at ? ` · used ${dayOfIn(familyZone, item.used_at)}` : ""}
                    {item.code && (
                      <>
                        {" · "}
                        <CopyCode code={item.code} />
                      </>
                    )}
                    <form action={restoreRewardUsed} style={{ display: "inline", marginLeft: "0.4rem" }}>
                      <input type="hidden" name="reward_id" value={item.id} />
                      <button type="submit" className="btn secondary btn-sm">Move back</button>
                    </form>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      <div className="dash-grid">
      <div className="card dash-money">
        {dbError ? (
          <p>We could not load your dashboard right now. Please refresh in a moment, and contact admin@litloot.net if it keeps happening.</p>
        ) : (
          <>
            <div className="balance-strip">
              <div>
                <span>In the pot</span>
                <strong>{money(availableCents)}</strong>
              </div>
              <div>
                <span>Promised to rewards</span>
                <strong>{money(allocatedCents)}</strong>
              </div>
              <div>
                <span>Left over</span>
                <strong>{money(remainingCents)}</strong>
                {leftNotYetCents > 0 && <span>{money(leftNotYetCents)} {leftNotYetWord}</span>}
              </div>
            </div>
            {clearingText && <p className="muted" style={{ margin: "0 0 0.5rem", fontSize: "0.85rem" }}>{clearingText}</p>}
            {overdrawn && (
              <div className="warning" role="alert">
                Waiting rewards are allocated {money(Math.abs(remainingCents))} more than the available balance. Add funds, or a reward may unlock short.
              </div>
            )}
            <p style={{ margin: "0.6rem 0 0" }}>
              <Link href="/parent/funds" className="btn btn-sm">Add funds</Link>
            </p>
          </>
        )}
      </div>

      {!dbError && (
        <p className="dash-links" style={{ display: "flex", gap: "1.25rem", flexWrap: "wrap", margin: "0.4rem 0 1rem", fontSize: "0.95rem" }}>
          <Link href="/parent/shop">Shop</Link>
          <Link href="/parent/reward/new">Rewards</Link>
          <Link href="/parent/kid/new">Kids</Link>
        </p>
      )}

      {!dbError && (
        <>
          <div className="card dash-kids">
            <h2>Kids</h2>
            {log.length > 0 && (
              <p className="muted" style={{ margin: "0 0 0.6rem" }}>
                Family this week: {countText(log.reduce((n, l) => n + Number(l.pages), 0), "page")}
              </p>
            )}
            {kids.length > 1 && classes.length > 0 && !classes.some((c) => {
              const max = Number(c.max_location);
              const total = Number(c.total_locations);
              const target = Number(c.pages ?? 0);
              const done = c.criteria_type === "finish_book" ? total > 0 && max >= total - 1 : max >= target;
              return !done && c.due_date && c.due_date < dueToday;
            }) && (
              <p className="unlocked" style={{ margin: "0 0 0.6rem" }}>Nothing overdue.</p>
            )}
            {kids.length > 0 && (
              kids.map((kid) => {
                const kidProgress = progress.filter((p) => p.child_id === kid.id);
                const kidRewards = rewards.filter((r) => r.child_id === kid.id);
                const kidLog = log.filter((l) => l.child_id === kid.id);
                const kidClasses = classes.filter((c) => c.child_id === kid.id);
                // P440: classes this kid is in that have no assignments yet.
                const emptyKidClasses = enrolledClasses.filter(
                  (e) => e.child_id === kid.id && !kidClasses.some((c) => c.class_id === e.class_id)
                );
                const today = days[days.length - 1];
                const goal = dailyGoalPages(kid.daily_goal_pages);
                const todayPages = kidLog
                  .filter((l) => l.day === today)
                  .reduce((n, l) => n + Number(l.pages), 0);
                const dueByDay = new Map<string, "overdue" | "done" | "open">();
                let overdueCount = 0;
                let allDone = kidClasses.length > 0;
                for (const item of kidClasses) {
                  const max = Number(item.max_location);
                  const total = Number(item.total_locations);
                  const target = Number(item.pages ?? 0);
                  const done =
                    item.criteria_type === "finish_book"
                      ? total > 0 && max >= total - 1
                      : max >= target;
                  if (!done) allDone = false;
                  if (!done && item.due_date && item.due_date < dueToday) overdueCount += 1;
                  if (!item.due_date) continue;
                  const status: "overdue" | "done" | "open" = done
                    ? "done"
                    : item.due_date < dueToday
                      ? "overdue"
                      : "open";
                  const existing = dueByDay.get(item.due_date);
                  const next =
                    existing === "overdue" || status === "overdue"
                      ? "overdue"
                      : existing === "done" && status === "done"
                        ? "done"
                        : status === "done" && !existing
                          ? "done"
                          : "open";
                  dueByDay.set(item.due_date, next);
                }
                const kidStatus: "overdue" | "done" | "open" = overdueCount > 0
                  ? "overdue"
                  : allDone
                    ? "done"
                    : "open";
                const todayMet = todayPages >= goal;
                const pendingAssignments = kidClasses.filter((item) => {
                  const max = Number(item.max_location);
                  const total = Number(item.total_locations);
                  const target = Number(item.pages ?? 0);
                  const done =
                    item.criteria_type === "finish_book"
                      ? total > 0 && max >= total - 1
                      : max >= target;
                  return !done;
                }).length;
                const pendingRewards = kidRewards.filter((r) => r.status === "active").length;
                return (
                  <div key={kid.id} className="kid-block">
                    <p style={{ display: "flex", alignItems: "baseline", gap: "1rem", flexWrap: "wrap" }}>
                      <span className="kid-name">
                        {kid.display_name}
                      </span>
                      <span className={kidStatus === "overdue" ? "overdue" : kidStatus === "done" ? "unlocked" : "muted"}>
                        {kidStatus === "overdue" ? countText(overdueCount, "overdue assignment") : kidStatus === "done" ? "Caught up" : "In progress"}
                      </span>
                      <Link href={`/parent/kid/${kid.id}`}>Open</Link>
                      <Link href={`/kid/${kid.id}`} className="muted">Open kid view</Link>
                    </p>
                    <p className={todayMet ? "kid-meta unlocked" : "kid-meta muted"}>Today: {countText(todayPages, "page")} · goal {goal}</p>
                    <div className="progress-bar" style={{ margin: "0.3rem 0 0.5rem" }}>
                      <div className={"progress-fill" + (todayPages >= goal ? "" : todayPages > 0 ? " mid" : " low")} style={{ width: Math.min(100, Math.round((todayPages / Math.max(goal, 1)) * 100)) + "%" }} />
                    </div>
                    <p className="kid-meta muted">This week: {countText(kidLog.reduce((n, l) => n + Number(l.pages), 0), "page")}</p>
                    <p className="kid-meta" style={{ margin: "0.2rem 0" }}>
                      {pendingAssignments} pending assignment{pendingAssignments === 1 ? "" : "s"}
                      {overdueCount > 0 ? <span className="overdue">, {overdueCount} overdue</span> : null}
                      {"; "}
                      {pendingRewards} waiting reward{pendingRewards === 1 ? "" : "s"}
                    </p>
                    {overdueCount === 0 && kidClasses.length > 0 && (
                      <p className="unlocked" style={{ margin: "0.25rem 0" }}>Nothing overdue.</p>
                    )}
                    <details style={{ marginTop: "0.5rem" }}>
                      <summary style={{ cursor: "pointer", color: "var(--accent)", minHeight: "44px", display: "inline-flex", alignItems: "center" }}>Details</summary>
                    {kidClasses.length > 0 && (
                      <>
                        <p className="section-head">Classes</p>
                        {/* P364: one group per class id (same-named classes stay separate). */}
                        {[...new Set(kidClasses.map((item) => item.class_id))].map((classId) => {
                          const classItems = kidClasses.filter((item) => item.class_id === classId);
                          const className = classItems[0]?.class_name ?? "";
                          let classOverdue = 0;
                          let classDone = classItems.length > 0;
                          for (const item of classItems) {
                            const max = Number(item.max_location);
                            const total = Number(item.total_locations);
                            const target = Number(item.pages ?? 0);
                            const done =
                              item.criteria_type === "finish_book"
                                ? total > 0 && max >= total - 1
                                : max >= target;
                            if (!done) classDone = false;
                            if (!done && item.due_date && item.due_date < dueToday) classOverdue += 1;
                          }
                          const classStatus: "overdue" | "done" | "open" =
                            classOverdue > 0 ? "overdue" : classDone ? "done" : "open";
                          return (
                            <div key={classId}>
                              <p className={`group-head${classStatus === "overdue" ? " overdue" : classStatus === "done" ? " unlocked" : ""}`}>
                                {className}
                                <span className={`count${classOverdue > 0 ? " overdue" : " unlocked"}`}>
                                  {" · "}
                                  {classOverdue} overdue
                                </span>
                              </p>
                              <ul className="reward-list">
                                {classItems.map((item, i) => {
                                  const max = Number(item.max_location);
                                  const total = Number(item.total_locations);
                                  const target = Number(item.pages ?? 0);
                                  const done =
                                    item.criteria_type === "finish_book"
                                      ? total > 0 && max >= total - 1
                                      : max >= target;
                                  const overdue = !done && !!item.due_date && item.due_date < dueToday;
                                  const shown = goalProgressLabel(item.criteria_type, max, item.criteria_type === "finish_book" ? total : target);
                                  const due = dueLabel(item.due_date, dueToday, done);
                                  const fill = item.criteria_type === "finish_book"
                                    ? bookPercent(max, total)
                                    : target > 0 ? Math.round((Math.min(max, target) / target) * 100) : 0;
                                  return (
                                    <li
                                      key={`${item.class_name}-${item.title}-${i}`}
                                      className={done ? "unlocked" : overdue ? "overdue" : ""}
                                      style={{ marginBottom: "0.5rem" }}
                                    >
                                      <div>{item.title} · {item.book_title}{due ? ` · ${due}` : ""}</div>
                                      <div style={{ fontSize: "0.85rem", marginTop: "0.15rem" }}>
                                        {done ? "done" : shown}
                                      </div>
                                      {!done && (item.criteria_type === "finish_book" ? total > 0 : target > 0) && (
                                        <div
                                          className="progress-bar"
                                          style={{ marginTop: "0.25rem" }}
                                          role="progressbar"
                                          aria-valuemin={0}
                                          aria-valuemax={100}
                                          aria-valuenow={fill}
                                          aria-label="Assignment progress"
                                        >
                                          <div className="progress-fill" style={{ width: `${fill}%` }} />
                                        </div>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          );
                        })}
                      </>
                    )}
                    {kidClasses.length === 0 && emptyKidClasses.length > 0 && (
                      <p className="section-head">Classes</p>
                    )}
                    {emptyKidClasses.length > 0 && (
                      <ul className="reward-list">
                        {emptyKidClasses.map((c) => (
                          <li key={c.class_id}>
                            {c.class_name} <span className="muted">· no assignments yet</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {kidRewards.length > 0 && (
                      <>
                        <p className="section-head">Rewards</p>
                        <ul className="reward-list">
                          {kidRewards.map((reward) => (
                            <li
                              key={reward.id}
                              className={reward.status === "unlocked" ? "unlocked" : ""}
                              style={{ marginBottom: "0.4rem" }}
                            >
                              <div>{decodeEscapes(reward.face_value)}</div>
                              <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                                {criteriaLabel(
                                  reward.criteria_type,
                                  reward.pages,
                                  reward.title,
                                  reward.scope,
                                  reward.mode,
                                  reward.days
                                )} · {rewardStatusLabel(reward.status)}
                                {Number(reward.shortfall_cents) > 0
                                  ? ` (short ${money(Number(reward.shortfall_cents))})`
                                  : ""}
                              </div>
                              {waitingOnLimit.has(reward.id) && (
                                <div className="muted" style={{ fontSize: "0.85rem" }}>{parentDailyLimitMessage(kid.display_name)}</div>
                              )}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <div className="week">
                      {days.map((day) => {
                        const pages = kidLog
                          .filter((l) => l.day === day)
                          .reduce((n, l) => n + Number(l.pages), 0);
                        const met = pages >= goal;
                        const isToday = day === dueToday;
                        const label = WEEKDAY[new Date(day + "T12:00:00").getDay()];
                        return (
                          <div key={day} className={`day${met ? " on" : ""}${isToday ? " today" : ""}`}>
                            <div className="dot">{pages || ""}</div>
                            <span>{label}</span>
                          </div>
                        );
                      })}
                    </div>
                    <div className="legend">
                      <span><span className="swatch met"></span> goal met</span>
                      <span><span className="swatch overdue">•</span> overdue</span>
                      <span><span className="swatch unlocked">•</span> done</span>
                      <span><span className="swatch">•</span> open</span>
                    </div>
                    {kidProgress.length === 0 ? (
                      <p className="muted">No reading yet.</p>
                    ) : (
                      <>
                        <p className="section-head">Books</p>
                        <ul className="reward-list">
                          {kidProgress.map((p) => {
                            const pct = bookPercent(Number(p.max_location), Number(p.total_locations));
                            const bookAssignments = kidClasses.filter((a) => a.book_id === p.book_id);
                            let anyOverdue = false;
                            let bookDone = bookAssignments.length > 0;
                            for (const assignment of bookAssignments) {
                              const max = Number(assignment.max_location);
                              const total = Number(assignment.total_locations);
                              const target = Number(assignment.pages ?? 0);
                              const done =
                                assignment.criteria_type === "finish_book"
                                  ? total > 0 && max >= total - 1
                                  : max >= target;
                              if (!done) bookDone = false;
                              if (!done && assignment.due_date && assignment.due_date < dueToday) anyOverdue = true;
                            }
                            const bookStatus: "overdue" | "done" | "open" = anyOverdue
                              ? "overdue"
                              : bookDone
                                ? "done"
                                : "open";
                            return (
                              <li
                                key={p.book_id}
                                className={bookStatus === "overdue" ? "overdue" : bookStatus === "done" ? "unlocked" : ""}
                              >
                                {p.title} — {pct}%
                              </li>
                            );
                          })}
                        </ul>
                      </>
                    )}
                    </details>
                  </div>
                );
              })
            )}

          </div>



        </>
      )}
      </div>

    </main>
  );
}

