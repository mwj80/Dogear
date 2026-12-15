import { sql } from "./db";

/**
 * P535 (Matt, Dec 15): display only. How much of the family balance can pay for gift cards right now and how much is
 * still clearing, read from the P529 load holds (ledger available_at / load_review). This changes no money logic: gift
 * cards are still paid only when check-unlocks finds cleared funds.
 */
export type ClearingFunds = { clearingCents: number; inReviewCents: number; firstAt: string | null; lastAt: string | null };

export async function clearingFunds(householdId: string): Promise<ClearingFunds> {
  const rows = (await sql()`
    SELECT
      COALESCE(SUM(amount_cents) FILTER (WHERE load_review IS DISTINCT FROM 'pending' AND available_at > now()), 0)::int AS clearing,
      COALESCE(SUM(amount_cents) FILTER (WHERE load_review = 'pending'), 0)::int AS in_review,
      to_char(MIN(available_at) FILTER (WHERE load_review IS DISTINCT FROM 'pending' AND available_at > now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_at,
      to_char(MAX(available_at) FILTER (WHERE load_review IS DISTINCT FROM 'pending' AND available_at > now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_at
    FROM ledger
    WHERE household_id = ${householdId}::uuid AND kind = 'load'
  `) as { clearing: number; in_review: number; first_at: string | null; last_at: string | null }[];
  const r = rows[0];
  return { clearingCents: Number(r?.clearing ?? 0), inReviewCents: Number(r?.in_review ?? 0), firstAt: r?.first_at ?? null, lastAt: r?.last_at ?? null };
}

function money(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}

function etWhen(at: string) {
  const d = new Date(at);
  const day = d.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  return `${day} at ${time} ET`;
}

/** The part of the balance that cannot pay for gift cards yet (still clearing, or a load waiting for review). */
export function notUsableYetCents(potCents: number, f: ClearingFunds) {
  const held = Math.max(0, f.clearingCents) + Math.max(0, f.inReviewCents);
  return Math.max(0, Math.min(potCents, held));
}

/** The balance split into usable now / still clearing / waiting for review (they add up to the balance when it is above 0). */
export function clearingParts(potCents: number, f: ClearingFunds) {
  const notYet = notUsableYetCents(potCents, f);
  const usable = Math.max(0, potCents - notYet);
  const clearing = Math.min(notYet, Math.max(0, f.clearingCents));
  return { notYet, usable, clearing, review: notYet - clearing };
}

/** One plain line for the dashboard and the reward form, or null when nothing is clearing. */
export function clearingLine(potCents: number, f: ClearingFunds): string | null {
  const { notYet, usable, clearing, review } = clearingParts(potCents, f);
  if (notYet <= 0) return null;
  let line = `Usable now for gift cards: ${money(usable)}`;
  if (clearing > 0) {
    const when = f.firstAt
      ? f.lastAt && f.lastAt !== f.firstAt
        ? ` (usable in parts, starting ${etWhen(f.firstAt)})`
        : ` (usable starting ${etWhen(f.firstAt)})`
      : "";
    line += ` · Still clearing: ${money(clearing)}${when}`;
  }
  if (review > 0) line += ` · Waiting for review: ${money(review)}`;
  return line;
}
