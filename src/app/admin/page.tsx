import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { isAdmin } from "@/lib/admin";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { updateRates, approveRelease, rejectRelease, unfreezeHousehold } from "./actions";
import { PAYOUT_RULES, holdText } from "@/lib/payout-rules";
import { addCatalogBook } from "../parent/catalog-actions";
import { isUuid } from "@/lib/ids";
import { flashMessage, loadReviewSignals, SIGNAL_CARD_LIMIT } from "@/lib/review-signals";
import { ReviewSignals } from "./review-signals";
import { brandOfProduct } from "@/lib/curated-rewards";

export const metadata = { title: "Admin" };
export const dynamic = "force-dynamic";

type Rates = {
  robux_dollars_per_100: string;
  gift_multiplier: string;
  pizza_fixed_dollars: string;
  custom_default_dollars: string;
  updated_at: string | Date | null;
};

function updatedLabel(value: string | Date | null) {
  if (!value) return null;
  const iso = value instanceof Date ? value.toISOString() : String(value);
  return iso.slice(0, 16).replace("T", " ");
}

export default async function AdminPage({ searchParams }: { searchParams?: Promise<{ done?: string; r?: string }> }) {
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
           COALESCE((SELECT COUNT(*) FROM ledger l WHERE l.household_id = h.id AND l.kind = 'adjust' AND l.stripe_ref_id IS NOT NULL), 0)::int AS reversals,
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
  const sp = (await searchParams) ?? {};
  let flash: string | null = null;
  if (sp.done && sp.r && isUuid(sp.r)) {
    try {
      let row: Record<string, unknown> | null = null;
      if (sp.done === "unfrozen") {
        row = ((await db`SELECT u.email FROM households h JOIN users u ON u.id = h.parent_user_id WHERE h.id = ${sp.r}::uuid`)[0] as Record<string, unknown>) ?? null;
      } else if (sp.done === "approved" || sp.done === "rejected") {
        row = ((await db`
          SELECT rr.face_value, rr.status, rr.identifier, c.display_name AS kid,
                 COALESCE((SELECT SUM(l.amount_cents) FROM ledger l WHERE l.reward_id = rr.reward_id AND l.kind = 'adjust' AND l.note = 'Gift card canceled after freeze (credit)'), 0)::int AS credited_cents
          FROM reward_releases rr JOIN children c ON c.id = rr.child_id
          WHERE rr.id = ${sp.r}::uuid
        `)[0] as Record<string, unknown>) ?? null;
      }
      flash = flashMessage(sp.done, row as Parameters<typeof flashMessage>[1]);
    } catch (e) {
      console.error("admin flash failed", e instanceof Error ? e.message : e);
    }
  } else if (sp.done === "noop") {
    flash = flashMessage("noop", null);
  }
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
              min="1.00"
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
    
      <h2 style={{ marginTop: "2rem" }}>Gift cards on hold</h2>
      <p className="muted">
        A family's first gift card waits here for approval, and Approve sends it right away (no funds wait) unless the family is frozen. Later cards wait for funds to clear ({holdText(PAYOUT_RULES.holdHoursNewFamily)} for new families, {PAYOUT_RULES.holdHoursEstablished > 0 ? holdText(PAYOUT_RULES.holdHoursEstablished) : "no wait"} once established) or for the {usd(PAYOUT_RULES.dailyPayoutCapCents)} daily limit. Families past their first {PAYOUT_RULES.newFamilyDays} days also send cards of ${PAYOUT_RULES.reviewAtOrAboveCents / 100} or more here for review (Approve still waits for the family's funds to clear), and money from a card the family never used before waits {holdText(PAYOUT_RULES.newCardHoldHours)}. Once all families' gift cards today pass {usd(PAYOUT_RULES.siteDailyPayoutCapCents)}, new cards queue here until midnight ET; Approve sends one now. Reject cancels the card and returns its cost to the family balance.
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
                        ? `Visa, family under ${PAYOUT_RULES.visaReviewUntilFamilyDays} days: needs review`
                        : `$${PAYOUT_RULES.reviewAtOrAboveCents / 100} or more: needs review`
                      : r.identifier === "new_family_cap"
                        ? `New-family daily limit (${usd(PAYOUT_RULES.newFamiliesDailyPayoutCapCents)}): queued${r.held_until ? ` until ${day(r.held_until)}` : ""}`
                      : r.identifier === "site_cap"
                        ? `Site-wide daily limit (${usd(PAYOUT_RULES.siteDailyPayoutCapCents)}): queued${r.held_until ? ` until ${day(r.held_until)}` : ""}`
                        : r.identifier}
              <br />
              <span className="muted">
                Parent&apos;s label: &ldquo;{r.face_value}&rdquo;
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

      <h2 style={{ marginTop: "2rem" }}>Catalog</h2>
      <details open>
        <summary style={{ cursor: "pointer", fontWeight: 600 }}>Add a book to the catalog</summary>
        <form action={addCatalogBook} style={{ display: "grid", gap: "0.5rem", marginTop: "0.75rem", maxWidth: "36rem" }}>
          <input name="title" placeholder="Title" required />
          <input name="author" placeholder="Author" required />
          <input name="slug" placeholder="Slug (e.g. nancy-drew-1)" required />
          <input name="epub_path" placeholder="EPUB path (e.g. /books/nancy-drew-1.epub)" required />
          <input name="genre" placeholder="Genre" />
          <input name="publisher" placeholder="Publisher" />
          <input name="source" placeholder="Source (gutenberg, licensed, manual)" defaultValue="manual" />
          <input name="cover_url" placeholder="Cover image URL" />
          <input name="teaser" placeholder="One-sentence teaser" />
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <input name="age_min" type="number" placeholder="Min age" style={{ width: "6rem" }} />
            <input name="age_max" type="number" placeholder="Max age" style={{ width: "6rem" }} />
            <input name="price_cents" type="number" placeholder="Price (cents)" defaultValue="0" style={{ width: "8rem" }} />
          </div>
          <input name="series" placeholder="Series name" />
          <input name="series_number" type="number" placeholder="Series #" style={{ width: "6rem" }} />
          <label style={{ display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <input type="checkbox" name="drm_required" /> DRM required
          </label>
          <button type="submit" className="btn">Add to catalog</button>
        </form>
      </details>

    </main>
  );
}
