import { sql } from "./db";
import { sendEmailChecked } from "./email-checked";

/**
 * P334: gift cards and deleting a parent account.
 *
 * - Delivered, unredeemed cards (a reward link or code is stored: status 'pending' or 'unmatched' WITH a code) no longer
 *   block the delete. They are emailed to the parent's account email first, so they can still be used.
 * - Cards not delivered yet (ordering, held for a check or a limit, waiting for funds, or 'pending' with no link yet) still
 *   block: the order is in flight and there is nothing to hand over. No Tremendous cancel calls here.
 * - Cards marked used ('sent') no longer block either (P341). Like every card, they are archived before the delete and
 *   are not emailed.
 * Codes are never logged.
 */

export type DeliveredCard = { id: string; kid: string; face_value: string; when: string; code: string };
export type UndeliveredCounts = { processing: number; waiting: number };

function decodeEscapes(s: string) {
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function cardDate(iso: string | Date | null | undefined) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric" });
}

/** Cards in flight: processing = being created now (or no link yet); waiting = on hold or waiting for funds. */
export async function countUndeliveredCards(householdId: string): Promise<UndeliveredCounts> {
  const rows = await sql()`
    SELECT
      count(*) FILTER (WHERE rr.status = 'ordering' OR (rr.status = 'pending' AND (rr.code IS NULL OR rr.code = '')))::int AS processing,
      count(*) FILTER (WHERE rr.status IN ('held', 'awaiting_funds'))::int AS waiting
    FROM reward_releases rr
    JOIN children c ON c.id = rr.child_id
    WHERE c.household_id = ${householdId}::uuid
  `;
  const r = rows[0] as { processing?: number; waiting?: number } | undefined;
  return { processing: Number(r?.processing ?? 0), waiting: Number(r?.waiting ?? 0) };
}

/** Delivered, unredeemed cards, oldest first. withCodes false (the page) never reads the link or code. */
export async function listDeliveredCards(householdId: string, withCodes: boolean): Promise<DeliveredCard[]> {
  const db = sql();
  const rows = (await (withCodes
    ? db`
        SELECT rr.id::text AS id, c.display_name AS kid, rr.face_value, COALESCE(rr.ordered_at, rr.created_at) AS at, rr.code
        FROM reward_releases rr JOIN children c ON c.id = rr.child_id
        WHERE c.household_id = ${householdId}::uuid
          AND rr.code IS NOT NULL AND rr.code <> '' AND rr.status IN ('pending', 'unmatched')
        ORDER BY COALESCE(rr.ordered_at, rr.created_at), rr.id`
    : db`
        SELECT rr.id::text AS id, c.display_name AS kid, rr.face_value, COALESCE(rr.ordered_at, rr.created_at) AS at, ''::text AS code
        FROM reward_releases rr JOIN children c ON c.id = rr.child_id
        WHERE c.household_id = ${householdId}::uuid
          AND rr.code IS NOT NULL AND rr.code <> '' AND rr.status IN ('pending', 'unmatched')
        ORDER BY COALESCE(rr.ordered_at, rr.created_at), rr.id`)) as { id: string; kid: string | null; face_value: string | null; at: string | Date | null; code: string }[];
  return rows.map((r) => ({
    id: r.id,
    kid: String(r.kid ?? "Your child"),
    face_value: decodeEscapes(String(r.face_value ?? "")),
    when: cardDate(r.at),
    code: r.code
  }));
}

/** The parent's account email, from the users row (never from the form). */
export async function accountEmail(householdId: string): Promise<string | null> {
  const rows = await sql()`
    SELECT u.email FROM users u JOIN households h ON h.parent_user_id = u.id WHERE h.id = ${householdId}::uuid LIMIT 1
  `;
  const e = String((rows[0] as { email?: string } | undefined)?.email ?? "").trim();
  return e && e.includes("@") && !e.endsWith("@users.invalid") ? e : null;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** One email to the account email with every card. True only when the sender accepted it. */
export async function emailCardsBeforeDelete(to: string, cards: DeliveredCard[]): Promise<boolean> {
  const n = cards.length;
  const lines = cards.map((c, i) => `${i + 1}. ${c.kid}: ${c.face_value} gift card${c.when ? `, created ${c.when}` : ""}\n   ${c.code}`);
  const text = [
    `You are deleting your LitLoot account. ${n === 1 ? "This gift card was" : `These ${n} gift cards were`} created but not redeemed yet. This email is the only copy we send, so keep it and use ${n === 1 ? "it" : "them"} from the link or code below.`,
    "",
    ...lines,
    "",
    "If you did not ask to delete your account, email admin@litloot.net right away."
  ].join("\n");
  const html = `<p>You are deleting your LitLoot account. ${n === 1 ? "This gift card was" : `These ${n} gift cards were`} created but not redeemed yet. This email is the only copy we send, so keep it and use ${n === 1 ? "it" : "them"} from the link or code below.</p><ol>${cards
    .map((c) => {
      const code = /^https:\/\//i.test(c.code) ? `<a href="${escapeHtml(c.code)}">${escapeHtml(c.code)}</a>` : escapeHtml(c.code);
      return `<li>${escapeHtml(c.kid)}: ${escapeHtml(c.face_value)} gift card${c.when ? `, created ${escapeHtml(c.when)}` : ""}<br>${code}</li>`;
    })
    .join("")}</ol><p>If you did not ask to delete your account, email admin@litloot.net right away.</p>`;
  return sendEmailChecked({ to, subject: `LitLoot: your ${n === 1 ? "gift card" : `${n} gift cards`} from the account you deleted`, text, html });
}
