import { sql } from "./db";

// P240: read-only "Recent activity" for the parent funds page. Labels come from the ledger kind and
// note; Stripe ids, card fingerprints, review flags and reward codes are never selected or shown.
export type ActivityRow = { label: string; sign: "+" | "-" | ""; cents: number; at: string; pendingUntil: string | null };

type Raw = { kind: string; amount_cents: number; note: string | null; created_at: string | Date; available_at: string | Date | null; pending: boolean };

const UNLOCK_LABELS: Record<string, string> = {
  "Read-any-book unlock": "Reward unlocked: read any book",
  "Reach-page unlock": "Reward unlocked: reach a page",
  "Read-pages unlock": "Reward unlocked: read pages",
  "Daily-streak unlock": "Reward unlocked: daily streak",
  "Finish-book unlock": "Reward unlocked: finish a book"
};

export function activityLabel(kind: string, note: string | null): { label: string; sign: "+" | "-" | "" } {
  const n = (note ?? "").trim();
  if (kind === "load") return { label: "Added funds", sign: "+" };
  if (kind === "spend") {
    if (n.startsWith("Purchase: ")) {
      const title = n.slice("Purchase: ".length).trim().slice(0, 120);
      return { label: title ? `Book purchase: ${title}` : "Book purchase", sign: "-" };
    }
    if (UNLOCK_LABELS[n]) return { label: UNLOCK_LABELS[n], sign: "-" };
    if (n === "Cover shortfall") return { label: "Covered a gift card shortfall", sign: "-" };
    return { label: "Spent", sign: "-" };
  }
  if (kind === "adjust") {
    if (n.startsWith("Stripe refund")) return { label: "Card payment refunded", sign: "-" };
    if (n.startsWith("Stripe dispute")) return { label: "Card payment disputed", sign: "-" };
    if (n === "Gift card canceled after freeze (credit)") return { label: "Gift card canceled (credited back)", sign: "+" };
    if (n === "Refund shortfall after order failure") return { label: "Gift card order failed (credited back)", sign: "+" };
    // P391: money put back after a won dispute or a failed refund (the ledger row is negative, so it was shown
    // unsigned as "Balance adjustment"). These add to the balance.
    if (n.startsWith("Dispute won, credited back")) return { label: "Card dispute won (credited back)", sign: "+" };
    if (n.startsWith("Refund failed, credited back")) return { label: "Card refund failed (credited back)", sign: "+" };
    return { label: "Balance adjustment", sign: "" };
  }
  return { label: "Account activity", sign: "" };
}

export async function recentActivity(householdId: string, limit = 25): Promise<ActivityRow[]> {
  const db = sql();
  const rows = (await db`
    SELECT kind, amount_cents, note, created_at, available_at,
           (kind = 'load' AND available_at IS NOT NULL AND available_at > now()) AS pending
    FROM ledger
    WHERE household_id = ${householdId}::uuid
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit}
  `) as Raw[];
  return rows.map((r) => {
    const { label, sign } = activityLabel(r.kind, r.note);
    return {
      label,
      sign,
      cents: Math.abs(Number(r.amount_cents ?? 0)),
      at: new Date(r.created_at).toISOString(),
      pendingUntil: r.pending && r.available_at ? new Date(r.available_at).toISOString() : null
    };
  });
}
