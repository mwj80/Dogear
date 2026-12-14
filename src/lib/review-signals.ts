import { sql } from "./db";
import { stripe } from "./stripe";
import { PAID_MIN_GOAL_PAGES, countText } from "./goal-pages";

/**
 * P95: decision signals for the admin gift-card review. Read-only apart from
 * caching each load's card fingerprint (an opaque Stripe id, not a card number)
 * on its ledger row so repeat cards can be found later.
 */

export type Flag = "ok" | "check" | "info";
export type Signal = { label: string; text: string; flag: Flag };
export type Section = { key: "payment" | "pattern" | "reading" | "repeats"; title: string; signals: Signal[] };
export type Review = { sections: Section[]; checks: number; summary: string };

export const SIGNAL_CARD_LIMIT = 10; // cards on /admin that get Stripe lookups
const PAYMENTS_PER_FAMILY = 5; // latest Stripe loads looked up per family
const STRIPE_TIMEOUT_MS = 4000;
const BACKFILL_LIMIT = 20; // old loads whose fingerprint is filled in per page view
const LARGE_LOAD_CENTS = 5000;
const FAST_UNLOCK_MS = 5 * 60 * 1000;
const NEW_ACCOUNT_MS = 24 * 60 * 60 * 1000;

export type PaymentInfo = {
  sessionId: string;
  amountCents: number;
  at: string;
  fetched: boolean;
  brand?: string | null;
  last4?: string | null;
  funding?: string | null;
  country?: string | null;
  riskLevel?: string | null;
  billingName?: string | null;
  threeDS?: string | null;
  disputed?: boolean;
  refundedCents?: number;
  warning?: boolean;
  fingerprint?: string | null;
};

export type ReviewInput = {
  now: number;
  parentEmail: string;
  accountCreated: string;
  frozenReason: string | null;
  loads: { sessionId: string | null; amountCents: number; at: string }[];
  payments: PaymentInfo[];
  stripeLoadCount: number;
  reversalNotes: string[];
  reward: {
    faceValue: string;
    costCents: number;
    createdAt: string;
    unlockedAt: string | null;
    newPages: number | null; // pages of new reading the goal needs, when known
    goalLabel: string;
    creditedPages: number | null;
    cardValueCents?: number | null; // P231: the release's gift-card amount, shown when no family charge is recorded
  };
  sameCardFamilies: string[];
  fingerprintsKnown: number;
  sameEmailFamilies: string[];
};

const usd = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toFixed(2)}`;
const et = (v: string) =>
  new Date(v).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";

export function spanText(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return countText(s, "second");
  const m = Math.round(s / 60);
  if (m < 90) return `${m} minutes`;
  const h = Math.round((m / 60) * 10) / 10;
  if (h < 48) return `${h} hours`;
  return `${Math.round(h / 24)} days`;
}

/** Pure: turns gathered facts into flagged signals and a one-line summary. */
export function buildReview(i: ReviewInput): Review {
  const sections: Section[] = [];

  // 1. Payment
  const pay: Signal[] = [];
  let anyReversal = i.reversalNotes.length > 0 || /dispute|early fraud|refund/i.test(i.frozenReason ?? "");
  if (i.stripeLoadCount === 0) {
    pay.push({ label: "Payments", text: "No Stripe payment on record for this family.", flag: "info" });
  }
  for (const p of i.payments) {
    const head = `${usd(p.amountCents)} on ${et(p.at)}`;
    if (!p.fetched) {
      pay.push({ label: head, text: "Stripe details could not be loaded just now. Check this payment in Stripe.", flag: "check" });
      continue;
    }
    const problems: string[] = [];
    if (p.funding === "prepaid") problems.push("prepaid card");
    if (p.riskLevel === "elevated" || p.riskLevel === "highest") problems.push(`Stripe risk level ${p.riskLevel}`);
    if (p.country && p.country.toUpperCase() !== "US") problems.push(`card from ${p.country.toUpperCase()}, not the US`);
    if (p.disputed) problems.push("disputed");
    if (p.warning) problems.push("early fraud warning");
    if ((p.refundedCents ?? 0) > 0) problems.push(`${usd(p.refundedCents ?? 0)} refunded`);
    if (p.disputed || p.warning || (p.refundedCents ?? 0) > 0) anyReversal = true;
    const parts = [
      `${p.brand ? p.brand[0].toUpperCase() + p.brand.slice(1) : "Card"}${p.last4 ? ` ••${p.last4}` : ""}`,
      p.funding ?? "funding unknown",
      p.country ? p.country.toUpperCase() : "country unknown",
      `risk ${p.riskLevel ?? "not rated"}`,
      p.threeDS ? `3D Secure ${p.threeDS === "authenticated" ? "passed" : p.threeDS.replace(/_/g, " ")}` : "no 3D Secure",
      p.billingName ? `billing name ${p.billingName}` : "no billing name"
    ];
    pay.push({
      label: head,
      text: parts.join(" · ") + (problems.length ? ` — ${problems.join(", ")}` : ""),
      flag: problems.length ? "check" : "ok"
    });
  }
  pay.push(
    anyReversal
      ? { label: "Disputes, refunds, fraud warnings", text: "Something is on record for this family. See the lines above and the family's frozen status.", flag: "check" }
      : { label: "Disputes, refunds, fraud warnings", text: "None on record.", flag: "ok" }
  );
  sections.push({ key: "payment", title: "Payment", signals: pay });

  // 2. Pattern
  const pat: Signal[] = [];
  const signup = new Date(i.accountCreated).getTime();
  const loadAts = i.loads.map((l) => ({ ...l, t: new Date(l.at).getTime() })).sort((a, b) => a.t - b.t);
  const first = loadAts[0];
  const totalLoaded = loadAts.reduce((n, l) => n + l.amountCents, 0);
  pat.push({ label: "Account", text: `Signed up ${spanText(i.now - signup)} ago (${et(i.accountCreated)}).`, flag: "info" });
  if (first) {
    pat.push({
      label: "First load",
      text: `${usd(first.amountCents)} at ${et(first.at)}, ${spanText(first.t - signup)} after sign-up. Total loaded ${usd(totalLoaded)} in ${loadAts.length} load${loadAts.length === 1 ? "" : "s"}.`,
      flag: "info"
    });
  } else {
    pat.push({ label: "Loads", text: "No loads on record.", flag: "info" });
  }
  const rewardAt = new Date(i.reward.createdAt).getTime();
  if (first) {
    pat.push({ label: "Reward timing", text: `Reward created ${spanText(rewardAt - first.t)} after the first load.`, flag: "info" });
  }
  // P231: a gift-card reward with no recorded family charge (cost_cents 0, for example a QA seed) used to read
  // "costs the family $0.00". Show the card value instead, and say that no family charge is recorded.
  const cardValue = i.reward.cardValueCents != null && i.reward.cardValueCents > 0 ? i.reward.cardValueCents : null;
  pat.push({
    label: "Reward price vs goal",
    text:
      i.reward.costCents === 0
        ? cardValue != null
          ? `${i.reward.faceValue}: card value ${usd(cardValue)} (no family charge recorded); goal: ${i.reward.goalLabel}.`
          : `${i.reward.faceValue} (no family charge recorded); goal: ${i.reward.goalLabel}.`
        : `${i.reward.faceValue} costs the family ${usd(i.reward.costCents)}; goal: ${i.reward.goalLabel}.`,
    flag: "info"
  });
  const loadedFast = loadAts.filter((l) => l.t - signup <= NEW_ACCOUNT_MS).reduce((n, l) => n + l.amountCents, 0);
  const minimumGoal = i.reward.newPages != null && i.reward.newPages <= PAID_MIN_GOAL_PAGES;
  pat.push(
    loadedFast > LARGE_LOAD_CENTS && minimumGoal
      ? { label: "Pattern", text: `${usd(loadedFast)} loaded within 24 hours of sign-up, then a minimum-size paid reward (${countText(i.reward.newPages, "page")}).`, flag: "check" }
      : { label: "Pattern", text: "No large early load followed by a minimum-size reward.", flag: "ok" }
  );
  sections.push({ key: "pattern", title: "Pattern", signals: pat });

  // 3. Reading
  const rd: Signal[] = [];
  rd.push({
    label: "Pages credited",
    text: i.reward.creditedPages != null ? `${countText(i.reward.creditedPages, "page")} credited toward this reward. Goal: ${i.reward.goalLabel}.` : `Goal: ${i.reward.goalLabel}. Pages credited are not tracked for this goal type.`,
    flag: "info"
  });
  if (i.reward.unlockedAt) {
    const span = new Date(i.reward.unlockedAt).getTime() - rewardAt;
    // P231: judged on the goal size, not the running credited total (page_log is kept per day, so pages read days
    // after the unlock were counted and a normal card read "44 pages reached 0 seconds after the reward was created").
    // The running count stays on the "Pages credited" line above.
    const goalPages = i.reward.newPages ?? i.reward.creditedPages;
    const pages = goalPages ?? 0;
    const goalText = goalPages != null ? ` (goal: ${goalPages} ${goalPages === 1 ? "page" : "pages"})` : "";
    rd.push(
      pages >= PAID_MIN_GOAL_PAGES && span < FAST_UNLOCK_MS
        ? { label: "Speed", text: `Unlocked ${spanText(span)} after the reward was created${goalText}. That is faster than a person normally reads.`, flag: "check" }
        : { label: "Speed", text: `Unlocked ${spanText(span)} after the reward was created${goalText}.`, flag: "ok" }
    );
  } else {
    rd.push({ label: "Speed", text: "Not unlocked yet.", flag: "info" });
  }
  sections.push({ key: "reading", title: "Reading", signals: rd });

  // 4. Repeats
  const rp: Signal[] = [];
  if (i.sameCardFamilies.length) {
    rp.push({ label: "Same card", text: `${i.sameCardFamilies.length} other famil${i.sameCardFamilies.length === 1 ? "y" : "ies"} paid with the same card: ${i.sameCardFamilies.join(", ")}.`, flag: "check" });
  } else if (i.fingerprintsKnown > 0) {
    rp.push({ label: "Same card", text: "No other family has used this card.", flag: "ok" });
  } else {
    rp.push({ label: "Same card", text: "Card fingerprint not available yet, so repeats could not be checked.", flag: "info" });
  }
  rp.push(
    i.sameEmailFamilies.length
      ? { label: "Similar email", text: `${i.sameEmailFamilies.length} other famil${i.sameEmailFamilies.length === 1 ? "y uses" : "ies use"} the same email before the +: ${i.sameEmailFamilies.join(", ")}.`, flag: "check" }
      : { label: "Similar email", text: "No other family has a matching email.", flag: "ok" }
  );
  sections.push({ key: "repeats", title: "Repeats", signals: rp });

  const checks = sections.reduce((n, s) => n + s.signals.filter((x) => x.flag === "check").length, 0);
  return { sections, checks, summary: checks === 0 ? "All checks look normal" : `${checks} thing${checks === 1 ? "" : "s"} to check` };
}

/** What /admin tells the admin right after Approve, Reject or Unfreeze. */
export function flashMessage(
  kind: string,
  row: { face_value?: string; status?: string; identifier?: string; kid?: string; credited_cents?: number; email?: string } | null
) {
  if (kind === "noop") return "That card was already handled.";
  if (kind === "unfrozen") return row?.email ? `Unfrozen: ${row.email} can use LitLoot again.` : null;
  if (!row || !row.face_value) return null;
  const card = `${row.face_value} for ${row.kid ?? "the kid"}`;
  if (kind === "approved" || kind === "sent_now") {
    // P195: "Send now" is the admin button for cards held by the weekly or new-family limit.
    const verb = kind === "sent_now" ? "Sent now" : "Approved";
    if (row.status === "pending" || row.status === "sent") return `${verb}: ${card} was sent.`;
    if (row.status === "held") {
      const why =
        row.identifier === "clearing" ? "the family's funds are still clearing"
          : row.identifier === "daily_cap" ? "the daily limit is reached, so it sends tomorrow"
            : row.identifier === "site_cap" ? "the site-wide daily limit is reached, so it sends tomorrow"
              : row.identifier === "weekly_cap" ? "the family's 7-day limit is still reached"
                : row.identifier === "new_family_cap" ? "the new-family daily limit is still reached"
                  : row.identifier === "load_review" ? "a large load is waiting for approval"
                    : row.identifier === "first_review" || row.identifier === "review" ? "it still needs review"
                      : row.identifier === "frozen" ? "the family is frozen"
                        : "it is still being checked";
      return kind === "sent_now"
        ? `Sent now: ${card} is still on hold because ${why}.`
        : `Approved: ${card} is approved but not sent yet because ${why}.`;
    }
    if (row.status === "failed") return kind === "sent_now" ? `Send now: ordering ${card} failed. It needs a retry from the parent page.` : `Approved, but ordering ${card} failed. It needs a retry from the parent page.`;
    return `${verb}: ${card} is being processed.`;
  }
  if (kind === "rejected") {
    return Number(row.credited_cents ?? 0) > 0
      ? `Rejected: ${usd(Number(row.credited_cents))} returned to the family balance.`
      : `Rejected: ${card} was canceled.`;
  }
  return null;
}

// ---------------------------------------------------------------- data

type StripeCharge = {
  outcome?: { risk_level?: string | null } | null;
  payment_method_details?: { card?: { brand?: string | null; last4?: string | null; funding?: string | null; country?: string | null; fingerprint?: string | null; three_d_secure?: { result?: string | null } | null } | null } | null;
  billing_details?: { name?: string | null } | null;
  disputed?: boolean;
  amount_refunded?: number;
};
type StripeLike = {
  checkout: { sessions: { retrieve: (id: string, p: Record<string, unknown>) => Promise<unknown> } };
  radar?: { earlyFraudWarnings?: { list: (p: Record<string, unknown>) => Promise<{ data: unknown[] }> } };
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

function emailParts(email: string) {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  return { base: local.replace(/\+.*$/, ""), domain };
}

async function fetchPayment(client: StripeLike, load: { sessionId: string; amountCents: number; at: string }): Promise<PaymentInfo> {
  const base: PaymentInfo = { sessionId: load.sessionId, amountCents: load.amountCents, at: load.at, fetched: false };
  try {
    const session = (await withTimeout(
      client.checkout.sessions.retrieve(load.sessionId, { expand: ["payment_intent.latest_charge", "payment_intent.payment_method"] }),
      STRIPE_TIMEOUT_MS
    )) as { payment_intent?: unknown };
    const pi = session.payment_intent && typeof session.payment_intent === "object"
      ? (session.payment_intent as { id?: string; latest_charge?: unknown; payment_method?: unknown })
      : null;
    const charge = pi?.latest_charge && typeof pi.latest_charge === "object" ? (pi.latest_charge as StripeCharge) : null;
    const pm = pi?.payment_method && typeof pi.payment_method === "object"
      ? (pi.payment_method as { card?: { fingerprint?: string | null } })
      : null;
    if (!charge) return base;
    const card = charge.payment_method_details?.card ?? null;
    let warning = false;
    try {
      if (pi?.id && client.radar?.earlyFraudWarnings) {
        const efw = await withTimeout(client.radar.earlyFraudWarnings.list({ payment_intent: pi.id, limit: 1 }), STRIPE_TIMEOUT_MS);
        warning = efw.data.length > 0;
      }
    } catch {
      // The EFW lookup is best effort; the ledger and frozen reason still show warnings the webhook saw.
    }
    return {
      ...base,
      fetched: true,
      brand: card?.brand ?? null,
      last4: card?.last4 ?? null,
      funding: card?.funding ?? null,
      country: card?.country ?? null,
      riskLevel: charge.outcome?.risk_level ?? null,
      billingName: charge.billing_details?.name ?? null,
      threeDS: card?.three_d_secure?.result ?? null,
      disputed: Boolean(charge.disputed),
      refundedCents: Number(charge.amount_refunded ?? 0),
      warning,
      fingerprint: card?.fingerprint ?? pm?.card?.fingerprint ?? null
    };
  } catch {
    return base;
  }
}

/**
 * Gather and evaluate signals for the given held releases. Stripe is called
 * only for these cards' families, in parallel, once per payment per request.
 * Never throws: a card whose lookup fails gets a "check this" line instead.
 */
export async function loadReviewSignals(releaseIds: string[]): Promise<Map<string, Review>> {
  const out = new Map<string, Review>();
  const db = sql();
  let client: StripeLike | null = null;
  try {
    client = stripe() as unknown as StripeLike;
  } catch {
    client = null;
  }
  const payCache = new Map<string, Promise<PaymentInfo>>();
  const payment = (load: { sessionId: string; amountCents: number; at: string }) => {
    if (!client) return Promise.resolve<PaymentInfo>({ sessionId: load.sessionId, amountCents: load.amountCents, at: load.at, fetched: false });
    let p = payCache.get(load.sessionId);
    if (!p) {
      p = fetchPayment(client, load).then(async (info) => {
        if (info.fetched) {
          try {
            await db`UPDATE ledger SET card_fingerprint = ${info.fingerprint ?? ""} WHERE stripe_session_id = ${load.sessionId} AND card_fingerprint IS NULL`;
          } catch {
            // column missing or write failed: signals still render
          }
        }
        return info;
      });
      payCache.set(load.sessionId, p);
    }
    return p;
  };

  // Old loads get their card fingerprint filled in over a few page views so repeat cards can be found.
  const backfill = (async () => {
    if (!client) return;
    try {
      const rows = (await db`
        SELECT stripe_session_id AS sid, amount_cents, created_at::text AS at
        FROM ledger
        WHERE kind = 'load' AND stripe_session_id IS NOT NULL AND card_fingerprint IS NULL
        ORDER BY created_at DESC
        LIMIT ${BACKFILL_LIMIT}
      `) as { sid: string; amount_cents: number; at: string }[];
      await withTimeout(
        Promise.all(rows.map((r) => payment({ sessionId: r.sid, amountCents: Number(r.amount_cents), at: r.at }))),
        STRIPE_TIMEOUT_MS + 1000
      );
    } catch {
      // best effort
    }
  })();

  const cards = await Promise.all(
    releaseIds.map(async (releaseId) => {
      try {
        const rows = (await db`
          SELECT rr.id::text AS id, c.household_id::text AS household_id, c.id::text AS child_id,
                 r.face_value, r.cost_cents, r.created_at::text AS reward_created, r.unlocked_at::text AS unlocked_at,
                 rr.amount_cents AS release_amount_cents,
                 r.criteria_type, r.scope, r.book_id::text AS book_id, r.criteria_json,
                 u.email, u.created_at::text AS account_created, h.frozen_reason
          FROM reward_releases rr
          JOIN rewards r ON r.id = rr.reward_id
          JOIN children c ON c.id = rr.child_id
          JOIN households h ON h.id = c.household_id
          JOIN users u ON u.id = h.parent_user_id
          WHERE rr.id = ${releaseId}::uuid
          LIMIT 1
        `) as Record<string, unknown>[];
        const card = rows[0];
        if (!card) return null;
        const hh = String(card.household_id);
        const loads = (await db`
          SELECT stripe_session_id AS sid, amount_cents, created_at::text AS at
          FROM ledger WHERE household_id = ${hh}::uuid AND kind = 'load' ORDER BY created_at DESC LIMIT 20
        `) as { sid: string | null; amount_cents: number; at: string }[];
        const reversals = (await db`
          SELECT note FROM ledger WHERE household_id = ${hh}::uuid AND kind = 'adjust' AND stripe_ref_id IS NOT NULL
        `) as { note: string | null }[];

        const stripeLoads = loads.filter((l) => l.sid);
        const payments = await Promise.all(
          stripeLoads.slice(0, PAYMENTS_PER_FAMILY).map((l) => payment({ sessionId: String(l.sid), amountCents: Number(l.amount_cents), at: l.at }))
        );

        // Reading and goal facts
        const json = typeof card.criteria_json === "string" ? JSON.parse(card.criteria_json || "{}") : ((card.criteria_json as Record<string, unknown>) || {});
        const pages = Number(json.pages ?? 0) || 0;
        const days = Number(json.days ?? 0) || 0;
        const mode = String(json.mode ?? "");
        const locAtCreate = json.loc_at_create != null ? Number(json.loc_at_create) : null;
        const pagesAtCreate = Number(json.pages_at_create ?? 0) || 0;
        const type = String(card.criteria_type);
        let newPages: number | null = null;
        let goalLabel = "goal not described";
        let credited: number | null = null;
        const progress = card.book_id
          ? ((await db`SELECT max_location FROM progress WHERE child_id = ${String(card.child_id)}::uuid AND book_id = ${String(card.book_id)}::uuid LIMIT 1`) as { max_location: number }[])
          : [];
        const maxLoc = progress[0] ? Number(progress[0].max_location) : null;
        if (type === "daily_streak") {
          newPages = pages * days;
          goalLabel = `${countText(pages, "page")} a day for ${countText(days, "day")} (${countText(newPages, "page")})`;
        } else if (type === "finish_book") {
          goalLabel = "finish the book";
          if (maxLoc != null) credited = Math.max(0, maxLoc - (locAtCreate ?? 0));
        } else if (card.scope === "any" || mode === "read") {
          newPages = pages;
          goalLabel = `read ${countText(pages, "page")}`;
          const read = (card.scope === "any"
            ? await db`SELECT COALESCE(SUM(pages),0)::int AS n FROM page_log WHERE child_id = ${String(card.child_id)}::uuid`
            : await db`SELECT COALESCE(SUM(pages),0)::int AS n FROM page_log WHERE child_id = ${String(card.child_id)}::uuid AND book_id = ${String(card.book_id)}::uuid`) as { n: number }[];
          credited = Math.max(0, Number(read[0]?.n ?? 0) - pagesAtCreate);
        } else {
          newPages = Math.max(0, pages - (locAtCreate ?? 0));
          goalLabel = `reach page ${pages}${locAtCreate != null ? ` (${countText(newPages, "page")} past where the kid started)` : ""}`;
          if (maxLoc != null) credited = Math.max(0, maxLoc - (locAtCreate ?? 0));
        }

        // Repeats
        let fps: { fp: string }[] = [];
        try {
          fps = (await db`
            SELECT DISTINCT card_fingerprint AS fp FROM ledger
            WHERE household_id = ${hh}::uuid AND kind = 'load' AND card_fingerprint IS NOT NULL AND card_fingerprint <> ''
          `) as { fp: string }[];
        } catch {
          // fingerprint column not there: the other signals still show
        }
        return { releaseId, card, hh, loads, reversals, stripeLoads, payments, newPages, goalLabel, credited, fps: fps.map((f) => f.fp) };
      } catch (e) {
        console.error("review signals failed", releaseId, e instanceof Error ? e.message : e);
        return null;
      }
    })
  );
  await backfill; // fingerprints stored by now, so repeat lookups below see them

  for (const c of cards) {
    if (!c) continue;
    try {
      // Fingerprints found just now by the Stripe lookups, in case they were not stored yet.
      const fpSet = new Set<string>([...c.fps, ...c.payments.map((p) => p.fingerprint ?? "").filter(Boolean)]);
      const sameCard = new Set<string>();
      let fingerprintsKnown = fpSet.size;
      try {
        for (const fp of fpSet) {
          const rows = (await db`
            SELECT DISTINCT u.email FROM ledger l
            JOIN households h2 ON h2.id = l.household_id
            JOIN users u ON u.id = h2.parent_user_id
            WHERE l.card_fingerprint = ${fp} AND l.kind = 'load' AND l.household_id <> ${c.hh}::uuid
          `) as { email: string }[];
          rows.forEach((r) => sameCard.add(r.email));
        }
      } catch {
        fingerprintsKnown = 0; // repeat-card lookup unavailable: shown as "not checked", not as normal
      }
      const { base, domain } = emailParts(String(c.card.email));
      const sameEmail = (await db`
        SELECT u.email FROM households h2
        JOIN users u ON u.id = h2.parent_user_id
        WHERE h2.id <> ${c.hh}::uuid
          AND split_part(lower(u.email), '@', 2) = ${domain}
          AND regexp_replace(split_part(lower(u.email), '@', 1), '\\+.*$', '') = ${base}
      `) as { email: string }[];
      out.set(
        c.releaseId,
        buildReview({
          now: Date.now(),
          parentEmail: String(c.card.email),
          accountCreated: String(c.card.account_created),
          frozenReason: (c.card.frozen_reason as string | null) ?? null,
          loads: c.loads.map((l) => ({ sessionId: l.sid, amountCents: Number(l.amount_cents), at: l.at })),
          payments: c.payments,
          stripeLoadCount: c.stripeLoads.length,
          reversalNotes: c.reversals.map((r) => r.note ?? "reversal"),
          reward: {
            // P450: an old label stored with a literal arrow escape is shown as the arrow.
            faceValue: String(c.card.face_value).replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))),
            costCents: Number(c.card.cost_cents),
            createdAt: String(c.card.reward_created),
            unlockedAt: (c.card.unlocked_at as string | null) ?? null,
            newPages: c.newPages,
            goalLabel: c.goalLabel,
            creditedPages: c.credited,
            cardValueCents: c.card.release_amount_cents != null ? Number(c.card.release_amount_cents) : null
          },
          sameCardFamilies: [...sameCard],
          fingerprintsKnown,
          sameEmailFamilies: sameEmail.map((r) => r.email)
        })
      );
    } catch (e) {
      console.error("review signals failed", c.releaseId, e instanceof Error ? e.message : e);
    }
  }
  return out;
}
