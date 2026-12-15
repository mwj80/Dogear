import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { isAdmin } from "@/lib/admin";
import { unrestoredDisputes, disputeStatus } from "@/lib/dispute-restore";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { updateRates, approveRelease, approveLoad, rejectRelease, sendReleaseNow, unfreezeHousehold, restoreWonDisputeAction } from "./actions";
import { PAYOUT_RULES, GIFT_MULTIPLIER_LIMITS, holdText } from "@/lib/payout-rules";
import { shownError } from "@/lib/form-error";
import { addCatalogBook } from "../parent/catalog-actions";
import { isUuid } from "@/lib/ids";
import { flashMessage, loadReviewSignals, SIGNAL_CARD_LIMIT } from "@/lib/review-signals";
import { ReviewSignals } from "./review-signals";
import { brandOfProduct } from "@/lib/curated-rewards";
import { updatedLabel } from "@/lib/admin-label";

export const metadata = { title: "Admin" };
export const dynamic = "force-dynamic";

type Rates = {
  robux_dollars_per_100: string;
  gift_multiplier: string;
  pizza_fixed_dollars: string;
  custom_default_dollars: string;
  updated_at: string | Date | null;
};

// P450: an old reward label stored with a literal arrow escape is shown as the arrow, like the parent pages (P446).
function decodeEscapes(s: string) {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export default async function AdminPage({ searchParams }: { searchParams?: Promise<{ done?: string; r?: string; error?: string; es?: string; dispute?: string; added?: string }> }) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  if (!(await isAdmin())) redirect("/parent");

  const db = sql();
  const rows = await db`SELECT * FROM admin_rates LIMIT 1`;
  const rates = (rows[0] as Rates | undefined) ?? {
    robux_dollars_per_100: "0.75",
    gift_multiplier: "1.20",
    pizza_fixed_dollars: "4.00",
    custom_default_dollars: "5.00",
    updated_at: null
  };
  const updated = updatedLabel(rates.updated_at);

  // P91 first-payout review queue and other held gift cards; P90 frozen households.
  const held = (await db`
    SELECT rr.id::text AS id, rr.identifier, rr.face_value, rr.created_at::text AS created_at,
           rr.held_until::text AS held_until, rr.reviewed_at IS NOT NULL AS reviewed,
           rr.amount_cents::int AS amount_cents, rw.criteria_json->>'tremendous_product_id' AS product_id,
           c.display_name AS kid, u.email AS parent_email, h.id::text AS household_id,
           h.created_at::text AS household_created,
           COALESCE((SELECT SUM(amount_cents) FROM ledger l WHERE l.household_id = h.id AND l.kind = 'load'), 0)::int AS loaded,
           COALESCE((SELECT COUNT(*) FROM ledger l WHERE l.household_id = h.id AND l.kind = 'adjust' AND l.stripe_ref_id IS NOT NULL AND l.amount_cents > 0), 0)::int AS reversals,
           COALESCE((SELECT COUNT(*) FROM reward_releases r2 JOIN children c2 ON c2.id = r2.child_id WHERE c2.household_id = h.id AND r2.ordered_at IS NOT NULL), 0)::int AS cards_sent
    FROM reward_releases rr
    LEFT JOIN rewards rw ON rw.id = rr.reward_id
    JOIN children c ON c.id = rr.child_id
    JOIN households h ON h.id = c.household_id
    JOIN users u ON u.id = h.parent_user_id
    WHERE rr.status = 'held'
    ORDER BY (rr.identifier = 'first_review' AND rr.reviewed_at IS NULL) DESC, rr.created_at
    LIMIT 100
  `) as {
    id: string; identifier: string; face_value: string; created_at: string; held_until: string | null; reviewed: boolean;
    amount_cents: number | null; product_id: string | null;
    kid: string; parent_email: string; household_id: string; household_created: string; loaded: number; reversals: number; cards_sent: number;
  }[];
  // P189: large loads waiting for review (they cannot pay for gift cards until approved).
  const reviewLoads = (await db`
    SELECT l.id::text AS id, l.amount_cents::int AS amount_cents, l.created_at::text AS created_at,
           l.available_at::text AS available_at, u.email, h.id::text AS household_id,
           (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY o.amount_cents) FROM ledger o
             WHERE o.household_id = l.household_id AND o.kind = 'load' AND o.id <> l.id
               AND o.created_at < l.created_at AND o.load_review IS DISTINCT FROM 'pending') AS usual_cents,
           (SELECT count(*)::int FROM ledger o WHERE o.household_id = l.household_id AND o.kind = 'adjust' AND o.stripe_ref_id IS NOT NULL AND o.amount_cents > 0) AS reversals,
           r.refunded_cents
    FROM ledger l
    JOIN households h ON h.id = l.household_id
    JOIN users u ON u.id = h.parent_user_id
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(a.amount_cents), 0)::int AS refunded_cents FROM ledger a
      WHERE a.household_id = l.household_id AND a.kind = 'adjust' AND a.stripe_ref_id IS NOT NULL
        AND a.note LIKE '%' || l.stripe_session_id || '%'
    ) r
    WHERE l.kind = 'load' AND l.load_review = 'pending' AND r.refunded_cents < l.amount_cents
    ORDER BY l.created_at
    LIMIT 50
  `) as { id: string; amount_cents: number; created_at: string; available_at: string | null; email: string; household_id: string; usual_cents: number | string | null; reversals: number; refunded_cents: number }[];
  const frozen = (await db`
    SELECT h.id::text AS id, u.email, h.frozen_at::text AS frozen_at, h.frozen_reason, h.pot_available_cents
    FROM households h JOIN users u ON u.id = h.parent_user_id
    WHERE h.frozen_at IS NOT NULL
    ORDER BY h.frozen_at DESC
  `) as { id: string; email: string; frozen_at: string; frozen_reason: string | null; pot_available_cents: number }[];
  // P95: decision signals for the cards shown (first-card reviews first), and the result of the last action.
  const signalIds = held.slice(0, SIGNAL_CARD_LIMIT).map((r) => r.id);
  let reviews = new Map<string, import("@/lib/review-signals").Review>();
  try {
    reviews = await loadReviewSignals(signalIds);
  } catch (e) {
    console.error("admin review signals failed", e instanceof Error ? e.message : e);
  }
  // P292: disputes we debited a family for that Stripe now says LitLoot WON (read live, newest 10; a Stripe error hides that row).
  const wonDisputes: { dispute_id: string; cents: number; email: string; at: string; frozen: boolean }[] = [];
  let otherDisputes = 0;
  try {
    const open = await unrestoredDisputes(10);
    const states = await Promise.all(open.map((d) => disputeStatus(d.dispute_id)));
    open.forEach((d, i) => { if (states[i]?.status === "won") wonDisputes.push(d); else otherDisputes += 1; });
  } catch (e) {
    console.error("admin won disputes failed", e instanceof Error ? e.message : e);
  }
  const sp = (await searchParams) ?? {};
  // P447 (Matt, Dec 14): confirmation after "Add to catalog". ?added=<book id>; the title is looked up from the
  // book id, never taken from the URL, and React escapes it when shown.
  let catalogAdded: string | null = null;
  if (isUuid(String(sp.added ?? ""))) {
    try {
      const rows = (await db`SELECT title FROM books WHERE id = ${String(sp.added)}::uuid LIMIT 1`) as { title: string }[];
      catalogAdded = String(rows[0]?.title ?? "").trim() || null;
    } catch {
      // lookup failed: no confirmation
    }
  }
  const formError = shownError(sp.error, sp.es);
  let flash: string | null = null;
  if (sp.done && sp.r && isUuid(sp.r)) {
    try {
      let row: Record<string, unknown> | null = null;
      if (sp.done === "unfrozen") {
        row = ((await db`SELECT u.email FROM households h JOIN users u ON u.id = h.parent_user_id WHERE h.id = ${sp.r}::uuid`)[0] as Record<string, unknown>) ?? null;
      } else if (sp.done === "approved" || sp.done === "sent_now" || sp.done === "rejected") {
        row = ((await db`
          SELECT rr.face_value, rr.status, rr.identifier, c.display_name AS kid,
                 COALESCE((SELECT SUM(l.amount_cents) FROM ledger l WHERE l.reward_id = rr.reward_id AND l.kind = 'adjust' AND l.note = 'Gift card canceled after freeze (credit)'), 0)::int AS credited_cents
          FROM reward_releases rr JOIN children c ON c.id = rr.child_id
          WHERE rr.id = ${sp.r}::uuid
        `)[0] as Record<string, unknown>) ?? null;
      }
      // P450: show an old label's literal arrow escape as the arrow in the confirmation too.
      if (row && typeof row.face_value === "string") row = { ...row, face_value: decodeEscapes(row.face_value) };
      flash = flashMessage(sp.done, row as Parameters<typeof flashMessage>[1]);
    } catch (e) {
      console.error("admin flash failed", e instanceof Error ? e.message : e);
    }
  } else if (sp.done === "noop") {
    flash = flashMessage("noop", null);
  }
  const disputeMsg: Record<string, string> = {
    restored: "Money given back for the won dispute. The family stays frozen until you unfreeze it.",
    already: "That dispute was already given back. Nothing changed.",
    not_won: "Stripe does not show that dispute as won, so nothing was given back.",
    not_found: "That dispute could not be found, so nothing was given back.",
    stripe_error: "Stripe could not be reached, so nothing was given back. Try again."
  };
  if (typeof sp.dispute === "string" && disputeMsg[sp.dispute]) flash = disputeMsg[sp.dispute];
  if (sp.done === "load_approved") flash = "Approved: the load can pay for gift cards once its normal funds hold ends.";
  const usd = (c: number) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toFixed(2)}`;
  const day = (v: string | null) => (v ? new Date(v).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET" : "");

  return (
    <main>
      <header className="top">
        <Link href="/parent">Back to parent</Link>
        {" · "}
        <Link href="/admin/kid-access">Kid sign-in help</Link>
      </header>
      {flash && (
        <p role="status" className="card" style={{ background: "#e8f5e9", borderColor: "#2e7d32", fontWeight: 600 }}>{flash}</p>
      )}
      {formError && (
        <p role="alert" className="card" style={{ background: "#ffebee", borderColor: "#c62828", fontWeight: 600 }}>{formError}</p>
      )}
      <h1>Admin rates</h1>
      <p>
        These set the cost from balance for new and edited rewards. Existing rewards keep the cost they were saved with.
      </p>

      <div className="card">
        <form action={updateRates} className="stack">
          <label>
            Markup multiplier
            <input
              name="gift_multiplier"
              type="number"
              min={GIFT_MULTIPLIER_LIMITS.min.toFixed(2)}
              max={GIFT_MULTIPLIER_LIMITS.max.toFixed(2)}
              step="0.01"
              defaultValue={Number(rates.gift_multiplier)}
            />
          </label>
          <p className="muted">A $5 gift card at the current multiplier costs that amount times the multiplier. Custom rewards are not marked up.</p>

          <button type="submit" className="btn">
            Save rates
          </button>
          {updated && <p className="muted">Last updated {updated}</p>}
        </form>
      </div>
    
      <h2 style={{ marginTop: "2rem" }}>Large loads waiting for review</h2>
      <p className="muted">
        A load from a family past its first {PAYOUT_RULES.newFamilyDays} days goes here when it is more than {PAYOUT_RULES.loadReviewMultiple}x the family&apos;s usual load (the median of its earlier loads) and at least {usd(PAYOUT_RULES.loadReviewMinCents)}. It is in the family&apos;s balance, but it cannot pay for gift cards until you approve it (its normal funds hold still applies after that). If it looks wrong, refund it in Stripe.
      </p>
      {reviewLoads.length === 0 ? (
        <p className="muted">No loads waiting.</p>
      ) : (
        reviewLoads.map((l) => (
          <div key={l.id} className="card">
            <strong>{usd(l.amount_cents)} load</strong> · {l.email} · {day(l.created_at)}
            <br />
            <span className="muted">
              Usual load {l.usual_cents != null ? usd(Math.round(Number(l.usual_cents))) : "unknown"} · refunds/disputes {l.reversals}
              {Number(l.refunded_cents) > 0 ? ` · ${usd(Number(l.refunded_cents))} of this load already refunded` : ""}
              {l.available_at ? ` · funds hold until ${day(l.available_at)}` : ""}
            </span>
            <form action={approveLoad} style={{ marginTop: "0.3rem" }}>
              <input type="hidden" name="ledger_id" value={l.id} />
              <button type="submit" className="btn btn-sm">Approve load</button>
            </form>
          </div>
        ))
      )}

      <h2 style={{ marginTop: "2rem" }}>Gift cards on hold</h2>
      <p className="muted">
        A family&apos;s first gift card waits here for approval, and Approve sends it right away (no funds wait) unless the family is frozen. Later cards wait for funds to clear ({holdText(PAYOUT_RULES.holdHoursNewFamily)} for new families, {PAYOUT_RULES.holdHoursEstablished > 0 ? holdText(PAYOUT_RULES.holdHoursEstablished) : "no wait"} once established) or for the {usd(PAYOUT_RULES.dailyPayoutCapCents)} daily limit. During a family&apos;s first {PAYOUT_RULES.newFamilyDays} days every later card also comes here for review, and after that cards of ${PAYOUT_RULES.reviewAtOrAboveCents / 100} or more do (Approve still waits for the family&apos;s funds to clear), and money from a card the family never used before waits {holdText(PAYOUT_RULES.newCardHoldHours)}. Once all families&apos; gift cards today pass {usd(PAYOUT_RULES.siteDailyPayoutCapCents)}, new cards queue here until midnight ET; Approve sends one now. Send now sends a card waiting on the family 7-day limit or the new-family daily limit past that one limit only (funds, review, the family daily limit and the site-wide limit still apply). Reject cancels the card and returns its cost to the family balance.
      </p>
      {held.length === 0 ? (
        <p className="muted">Nothing on hold.</p>
      ) : (
        <ul className="reward-list">
          {held.map((r) => (
            <li key={r.id}>
              {/* P171: the real card (brand from the product, amount from the release); the parent's label is secondary. */}
              <strong>
                {brandOfProduct(r.product_id) ?? (r.product_id ? `Unknown card (${r.product_id})` : "Unknown card")}{" "}
                {r.amount_cents != null ? usd(r.amount_cents) : "amount unknown"}
              </strong>{" "}
              for {r.kid} · {r.parent_email}
              {" · "}
              {r.identifier === "first_review" && !r.reviewed
                ? "First gift card: needs review"
                : r.identifier === "clearing"
                  ? `Funds clearing${r.held_until ? ` until ${day(r.held_until)}` : ""}`
                  : r.identifier === "daily_cap"
                    ? "Daily limit reached"
                    : r.identifier === "review" && !r.reviewed
                      ? r.amount_cents != null && r.amount_cents < PAYOUT_RULES.reviewAtOrAboveCents
                        ? brandOfProduct(r.product_id) === "Visa"
                          ? `Visa, family under ${PAYOUT_RULES.visaReviewUntilFamilyDays} days: needs review`
                          : `Family in its first ${PAYOUT_RULES.newFamilyDays} days: needs review`
                        : `$${PAYOUT_RULES.reviewAtOrAboveCents / 100} or more: needs review`
                      : r.identifier === "weekly_cap"
                        ? `Family 7-day limit: queued${r.held_until ? ` until ${day(r.held_until)}` : ""}`
                      : r.identifier === "load_review"
                        ? "Waiting for a large load to be approved (see above)"
                      : r.identifier === "new_family_cap"
                        ? `New-family daily limit (${usd(PAYOUT_RULES.newFamiliesDailyPayoutCapCents)}): queued${r.held_until ? ` until ${day(r.held_until)}` : ""}`
                      : r.identifier === "site_cap"
                        ? `Site-wide daily limit (${usd(PAYOUT_RULES.siteDailyPayoutCapCents)}): queued${r.held_until ? ` until ${day(r.held_until)}` : ""}`
                        : r.identifier}
              <br />
              <span className="muted">
                Parent&apos;s label: &ldquo;{decodeEscapes(r.face_value)}&rdquo;
              </span>
              <br />
              <span className="muted">
                Unlocked {day(r.created_at)} · family since {day(r.household_created)} · loaded {usd(r.loaded)} · refunds/disputes {r.reversals} · cards sent {r.cards_sent}
              </span>
              {signalIds.includes(r.id) ? (
                <ReviewSignals review={reviews.get(r.id)} />
              ) : (
                <p className="muted" style={{ margin: "0.3rem 0" }}>Review details load for the first {SIGNAL_CARD_LIMIT} cards. Handle those first, then this one will show them.</p>
              )}
              <div style={{ display: "flex", gap: "0.4rem", marginTop: "0.3rem", flexWrap: "wrap" }}>
                {(((r.identifier === "first_review" || r.identifier === "review") && !r.reviewed) || r.identifier === "site_cap") && (
                  <form action={approveRelease}>
                    <input type="hidden" name="release_id" value={r.id} />
                    <button type="submit" className="btn btn-sm">Approve</button>
                  </form>
                )}
                {(r.identifier === "weekly_cap" || r.identifier === "new_family_cap") && (
                  <form action={sendReleaseNow}>
                    <input type="hidden" name="release_id" value={r.id} />
                    <button type="submit" className="btn btn-sm">Send now</button>
                  </form>
                )}
                <form action={rejectRelease}>
                  <input type="hidden" name="release_id" value={r.id} />
                  <button type="submit" className="btn btn-secondary btn-sm">Reject</button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}

      <h2 style={{ marginTop: "2rem" }}>Frozen families</h2>
      <p className="muted">Frozen after a dispute or an early fraud warning: no new rewards, unlocks, gift cards, loads or account deletion.</p>
      {frozen.length === 0 ? (
        <p className="muted">No frozen families.</p>
      ) : (
        <ul className="reward-list">
          {frozen.map((h) => (
            <li key={h.id}>
              {h.email} · frozen {day(h.frozen_at)} · {h.frozen_reason} · balance {usd(Number(h.pot_available_cents))}
              <form action={unfreezeHousehold} style={{ display: "inline", marginLeft: "0.4rem" }}>
                <input type="hidden" name="household_id" value={h.id} />
                <button type="submit" className="btn btn-secondary btn-sm">Unfreeze</button>
              </form>
            </li>
          ))}
        </ul>
      )}

      <h2 style={{ marginTop: "2rem" }}>Won disputes</h2>
      <p className="muted">A dispute LitLoot won (Stripe says so right now) took money from a family that is owed it back. Giving it back does not unfreeze the family. {otherDisputes > 0 ? `${otherDisputes} other dispute${otherDisputes === 1 ? "" : "s"} not won (open or lost).` : ""}</p>
      {wonDisputes.length === 0 ? (
        <p className="muted">No won disputes waiting.</p>
      ) : (
        <ul className="reward-list">
          {wonDisputes.map((d) => (
            <li key={d.dispute_id}>
              {d.email} · taken {day(d.at)} · {usd(Number(d.cents))}{d.frozen ? " · still frozen" : ""}
              <form action={restoreWonDisputeAction} style={{ display: "inline", marginLeft: "0.4rem" }}>
                <input type="hidden" name="dispute_id" value={d.dispute_id} />
                <button type="submit" className="btn btn-secondary btn-sm">Give money back</button>
              </form>
            </li>
          ))}
        </ul>
      )}

      <h2 style={{ marginTop: "2rem" }}>Catalog</h2>
      {catalogAdded && (
        <p role="status" className="card" style={{ background: "#e8f5e9", borderColor: "#2e7d32", fontWeight: 600 }}>Added {catalogAdded} to the catalog.</p>
      )}
      <details open>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Add a book to the catalog</summary>
        <form action={addCatalogBook} style={{ display: "grid", gap: "0.5rem", marginTop: "0.75rem", maxWidth: "36rem" }}>
          <input aria-label="Title" name="title" maxLength={200} placeholder="Title" required />
          <input aria-label="Author" name="author" maxLength={200} placeholder="Author" required />
          <input aria-label="Slug" name="slug" maxLength={100} placeholder="Slug (e.g. nancy-drew-1)" required />
          <input aria-label="EPUB path" name="epub_path" maxLength={300} placeholder="EPUB path (e.g. /books/nancy-drew-1.epub)" required />
          <input aria-label="Genre" name="genre" maxLength={60} placeholder="Genre" />
          <input aria-label="Publisher" name="publisher" maxLength={120} placeholder="Publisher" />
          <input aria-label="Source (gutenberg, licensed, manual)" name="source" maxLength={30} placeholder="Source (gutenberg, licensed, manual)" defaultValue="manual" />
          <input aria-label="Cover image URL" name="cover_url" maxLength={500} placeholder="Cover image URL" />
          <input aria-label="One-sentence teaser" name="teaser" maxLength={500} placeholder="One-sentence teaser" />
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <input aria-label="Minimum age" name="age_min" type="number" min={0} max={18} step={1} placeholder="Min age" style={{ width: "6rem" }} />
            <input aria-label="Maximum age" name="age_max" type="number" min={0} max={18} step={1} placeholder="Max age" style={{ width: "6rem" }} />
            <input aria-label="Price in cents" name="price_cents" type="number" min={0} max={100000} step={1} placeholder="Price (cents)" defaultValue="0" style={{ width: "8rem" }} />
          </div>
          <input aria-label="Series name" name="series" maxLength={120} placeholder="Series name" />
          <input aria-label="Series number" name="series_number" type="number" min={1} max={1000} step={1} placeholder="Series #" style={{ width: "6rem" }} />
          <label style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <input type="checkbox" name="drm_required" /> DRM required
          </label>
          <button type="submit" className="btn">Add to catalog</button>
        </form>
      </details>

    </main>
  );
}
