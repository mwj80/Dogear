import { sql } from "./db";
import { sendEmail } from "./email";
import { freezeHousehold } from "./fraud";
import { stripe } from "./stripe";

/**
 * P108 (M6): when a household is frozen for a dispute or early fraud warning, the card that
 * paid is suspect. Freeze every other household that loaded money with the same Stripe card
 * fingerprint (an opaque id, never a card number) and email the admins the list, including
 * deleted accounts found in money_records_archive. Idempotent: households already frozen are
 * listed but not touched, and the summary email goes out only when something was newly frozen,
 * so a redelivered webhook event sends nothing new. A card shared on purpose (two families
 * paying with one card) is frozen too: an admin can unfreeze it on /admin.
 */

const MAX_FREEZE = 20;

function adminEmails() {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** Fingerprint of the card that paid a Checkout session: stored on the ledger, else asked from Stripe. */
async function fingerprintForSession(sessionId: string): Promise<string | null> {
  const rows = (await sql()`
    SELECT card_fingerprint AS fp FROM ledger
    WHERE stripe_session_id = ${sessionId} AND kind = 'load'
    LIMIT 1
  `) as { fp: string | null }[];
  const stored = rows[0]?.fp;
  if (stored) return stored;
  // P307: the family may have deleted its account; its load (with the fingerprint) is then in the archive.
  const archived = (await sql()`
    SELECT record->>'card_fingerprint' AS fp FROM money_records_archive
    WHERE source = 'ledger' AND record->>'kind' = 'load' AND record->>'stripe_session_id' = ${sessionId}
      AND record->>'card_fingerprint' IS NOT NULL
    LIMIT 1
  `) as { fp: string | null }[];
  if (archived[0]?.fp) return archived[0].fp;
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

export async function freezeSameCardHouseholds(o: {
  householdId: string;
  sessionId: string;
  eventId: string;
  kind: "dispute" | "early fraud warning";
}) {
  const db = sql();
  const fp = await fingerprintForSession(o.sessionId);
  if (!fp) return { fingerprint: false, frozen: [] as string[], alreadyFrozen: [] as string[], deleted: [] as string[] };

  const others = (await db`
    SELECT h.id::text AS id, u.email, (h.frozen_at IS NOT NULL) AS frozen
    FROM households h
    JOIN users u ON u.id = h.parent_user_id
    WHERE h.id <> ${o.householdId}::uuid
      AND EXISTS (
        SELECT 1 FROM ledger l
        WHERE l.household_id = h.id AND l.kind = 'load' AND l.card_fingerprint = ${fp}
      )
    ORDER BY h.created_at
  `) as { id: string; email: string; frozen: boolean }[];

  const deleted = (await db`
    SELECT DISTINCT user_email FROM money_records_archive
    WHERE source = 'ledger' AND record->>'kind' = 'load' AND record->>'card_fingerprint' = ${fp}
      AND user_email IS NOT NULL
  `) as { user_email: string }[];

  const frozen: string[] = [];
  const alreadyFrozen: string[] = [];
  const notFrozen: string[] = [];
  for (const h of others) {
    if (h.frozen) { alreadyFrozen.push(`${h.email} (${h.id})`); continue; }
    if (frozen.length >= MAX_FREEZE) { notFrozen.push(`${h.email} (${h.id})`); continue; }
    const r = await freezeHousehold(h.id, `Same card as ${o.kind} ${o.eventId}`);
    if (r.newlyFrozen) frozen.push(`${h.email} (${h.id})`);
    else alreadyFrozen.push(`${h.email} (${h.id})`);
  }

  if (frozen.length || notFrozen.length) {
    const text = [
      `A Stripe ${o.kind} (${o.eventId}) was paid with a card that other families also used to add funds.`,
      `Frozen now (${frozen.length}): ${frozen.join("; ") || "none"}`,
      alreadyFrozen.length ? `Already frozen: ${alreadyFrozen.join("; ")}` : "",
      notFrozen.length ? `Not frozen (limit of ${MAX_FREEZE}): ${notFrozen.join("; ")}` : "",
      deleted.length ? `Deleted accounts that used the same card: ${deleted.map((d) => d.user_email).join(", ")}` : "",
      "Unfreeze any of them on /admin if the shared card is legitimate."
    ].filter(Boolean).join("\n");
    for (const to of adminEmails()) await sendEmail({ to, subject: "LitLoot: other families used the same card", text });
  }
  return { fingerprint: true, frozen, alreadyFrozen, deleted: deleted.map((d) => d.user_email) };
}
