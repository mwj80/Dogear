import { randomUUID, timingSafeEqual } from "crypto";
import { sql } from "./db";
import { checkUnlocks } from "./check-unlocks";
import { recordPages } from "./page-log";
import { ensureBookLocationCount } from "./book-locations";
import { offlineGrantMac } from "./kid-auth";

/**
 * P264: credit for reading done with no connection (option C, 208-offline-credit-design.md; Matt's calls: on by
 * default, family switch in parent settings, 90 locations per kid per New York day, no approval step).
 *
 * This is a SEPARATE path. saveProgressCore (progress.ts, the online credit rules) is not changed, and a save without
 * a grant never comes here.
 *
 * The device's word is never trusted for time. Everything is measured on the server:
 * - When a signed-in kid opens one of their books online, the server issues a GRANT for that book: a random id plus a
 *   random nonce, signed with the server secret (offlineGrantMac), valid OFFLINE_CREDIT.grantHours, single use.
 *   At most OFFLINE_CREDIT.maxOutstanding unredeemed grants per kid: issuing another retires the oldest.
 * - When the kid's device is back online, its queued save is sent once with the grant. The grant is claimed by one
 *   conditional UPDATE (only one request, from any device, can ever claim it). Then the credit is:
 *     min(claimed advance past the server's spot, perGrant,
 *         floor(server seconds since max(grant issued, end of the kid's last offline credit,
 *                                        the kid's last online credit (P268)) / paceSec),
 *         what is left of the kid's perDay offline allowance for today (America/New_York))
 * - The daily allowance and the kid's offline clock (offline_credit_days) are claimed together with one
 *   compare-and-set, so two devices syncing at once can never both spend the same minutes or the same allowance.
 *   The online clock (children.last_credit_at) is only READ here (P268: offline time can't overlap time already
 *   paid online), never changed, so the online rules are untouched. The service worker sends a queued save that
 *   holds a grant before any live save from the reader (P268), so the first online save after reconnecting can't
 *   move the online clock ahead of the offline credit.
 * - Opening the book online again refreshes its open grant (new issue time), so the window starts when the kid was
 *   last online in that book, not when the grant was first made.
 * - The credit is applied as "+k on top of the current spot, never past the claimed spot", page_log records it, and
 *   the usual checkUnlocks runs, so every payout limit (2 paid unlocks a day, family and site caps, reviews) applies
 *   exactly as for online reading.
 * - Anything wrong with the grant (unknown, altered, another kid's or book's, expired, retired, already used, offline
 *   credit turned off by the parent) is refused: the caller then handles the save as an ordinary online save.
 *
 * Needs the P264 migration (prompts/209-p264-candidate/migration.sql). If it is missing, issuing answers
 * "unavailable" and redeeming refuses, so everything behaves as P263 did.
 */
export const OFFLINE_CREDIT = { grantHours: 72, maxOutstanding: 3, perGrant: 90, perDay: 90, paceSec: 20 } as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const macOf = (id: string, childId: string, bookId: string, nonce: string) =>
  offlineGrantMac(`${id}:${childId.toLowerCase()}:${bookId.toLowerCase()}:${nonce}`);

function sameMac(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Is offline credit on for this kid's family? (On unless the parent turned it off.) Null if it can't be read. */
export async function offlineCreditOn(childId: string): Promise<boolean | null> {
  try {
    const rows = await sql()`
      SELECT COALESCE(h.offline_credit_off, false) AS off
      FROM children c JOIN households h ON h.id = c.household_id
      WHERE c.id = ${childId}::uuid LIMIT 1
    `;
    const r = rows[0] as { off?: boolean } | undefined;
    return r ? !r.off : false; // a kid with no family has no paid rewards to earn: nothing to grant
  } catch {
    return null;
  }
}

export type GrantResult =
  | { ok: true; grant: string; expiresAt: number }
  | { ok: false; reason: "off" | "not_owned" | "unavailable" };

/** Issues (or returns the still-open) grant for this kid and book. The caller has checked the kid's own session. */
export async function issueOfflineGrant(childId: string, bookId: string): Promise<GrantResult> {
  if (!UUID.test(childId) || !UUID.test(bookId)) return { ok: false, reason: "not_owned" };
  const on = await offlineCreditOn(childId);
  if (on === null) return { ok: false, reason: "unavailable" };
  if (!on) return { ok: false, reason: "off" };
  try {
    const db = sql();
    const owns = await db`SELECT 1 FROM kid_books WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid LIMIT 1`;
    if (!owns[0]) return { ok: false, reason: "not_owned" };
    // Old rows are dropped (used grants kept 30 days, retired ones 7).
    await db`
      DELETE FROM offline_grants
      WHERE child_id = ${childId}::uuid
        AND ((retired_at IS NOT NULL AND retired_at < now() - interval '7 days')
          OR (redeemed_at IS NOT NULL AND redeemed_at < now() - interval '30 days'))
    `;
    // Expired, unused grants are retired so they never count as open.
    await db`
      UPDATE offline_grants SET retired_at = now()
      WHERE child_id = ${childId}::uuid AND redeemed_at IS NULL AND retired_at IS NULL AND expires_at <= now()
    `;
    const read = async () =>
      (await db`
        SELECT id::text AS id, nonce, (extract(epoch FROM expires_at) * 1000)::bigint AS exp
        FROM offline_grants
        WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid AND redeemed_at IS NULL AND retired_at IS NULL
        LIMIT 1
      `)[0] as { id: string; nonce: string; exp: string | number } | undefined;
    let row = await read();
    if (row) {
      // P264: reopening the book online starts its offline window again (a new issue time and nonce, so the
      // earlier copy of this grant stops working). Moving the issue time later can only lower what it may pay.
      row = (await db`
        UPDATE offline_grants
        SET issued_at = now(), expires_at = now() + make_interval(hours => ${OFFLINE_CREDIT.grantHours}),
            nonce = ${randomUUID().replace(/-/g, "")}
        WHERE id = ${row.id}::uuid AND redeemed_at IS NULL AND retired_at IS NULL
        RETURNING id::text AS id, nonce, (extract(epoch FROM expires_at) * 1000)::bigint AS exp
      `)[0] as typeof row;
    } else {
      // Keep the newest (max - 1) open grants, then add this one (the unique index allows one open grant per book).
      const keep = OFFLINE_CREDIT.maxOutstanding - 1;
      await db`
        UPDATE offline_grants SET retired_at = now()
        WHERE id IN (
          SELECT id FROM offline_grants
          WHERE child_id = ${childId}::uuid AND redeemed_at IS NULL AND retired_at IS NULL
          ORDER BY issued_at DESC, id DESC OFFSET ${keep}
        )
      `;
      await db`
        INSERT INTO offline_grants (id, child_id, book_id, nonce, issued_at, expires_at)
        VALUES (${randomUUID()}::uuid, ${childId}::uuid, ${bookId}::uuid, ${randomUUID().replace(/-/g, "")}, now(),
                now() + make_interval(hours => ${OFFLINE_CREDIT.grantHours}))
        ON CONFLICT DO NOTHING
      `;
      // Two books opened at the same moment could leave one grant too many: retire the oldest beyond the limit.
      await db`
        UPDATE offline_grants SET retired_at = now()
        WHERE id IN (
          SELECT id FROM offline_grants
          WHERE child_id = ${childId}::uuid AND redeemed_at IS NULL AND retired_at IS NULL
          ORDER BY issued_at DESC, id DESC OFFSET ${OFFLINE_CREDIT.maxOutstanding}
        )
      `;
      row = await read();
    }
    if (!row) return { ok: false, reason: "unavailable" };
    return { ok: true, grant: `${row.id}.${macOf(row.id, childId, bookId, row.nonce)}`, expiresAt: Number(row.exp) };
  } catch (e) {
    console.error("offline grant failed", e instanceof Error ? e.message : e);
    return { ok: false, reason: "unavailable" };
  }
}

export type RedeemResult =
  | { ok: true; credited: number; unlocked: { id: string; face_value: string }[] }
  | { ok: false; reason: string };

/**
 * Redeems a grant for a save made offline. Returns ok:false (nothing changed) for any grant that may not pay, so the
 * caller can handle the save as an ordinary online save instead.
 */
export async function redeemOfflineCredit(input: {
  childId: string;
  bookId: string;
  maxLocation: number;
  totalLocations: number;
  currentCfi?: string;
  grant: string;
}): Promise<RedeemResult> {
  if (!UUID.test(input.childId) || !UUID.test(input.bookId)) return { ok: false, reason: "bad_ids" };
  if (!Number.isFinite(input.maxLocation) || !Number.isFinite(input.totalLocations)) return { ok: false, reason: "bad_numbers" };
  const parts = String(input.grant ?? "").split(".");
  if (parts.length !== 2 || !UUID.test(parts[0]) || !/^[0-9a-f]{64}$/.test(parts[1])) return { ok: false, reason: "malformed" };
  const [grantId, mac] = parts;
  const childId = input.childId.toLowerCase();
  const bookId = input.bookId.toLowerCase();
  const db = sql();

  let g: { child_id: string; book_id: string; nonce: string } | undefined;
  try {
    g = (await db`
      SELECT child_id::text AS child_id, book_id::text AS book_id, nonce
      FROM offline_grants WHERE id = ${grantId}::uuid LIMIT 1
    `)[0] as typeof g;
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (!g) return { ok: false, reason: "unknown" };
  if (!sameMac(mac, macOf(grantId, g.child_id, g.book_id, g.nonce))) return { ok: false, reason: "bad_signature" };
  if (g.child_id !== childId || g.book_id !== bookId) return { ok: false, reason: "wrong_kid_or_book" };
  if ((await offlineCreditOn(childId)) !== true) return { ok: false, reason: "off" };
  const owns = await db`SELECT 1 FROM kid_books WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid LIMIT 1`;
  if (!owns[0]) return { ok: false, reason: "not_owned" };

  // Single use: exactly one request (from any device) can claim the grant.
  const claimed = (await db`
    UPDATE offline_grants SET redeemed_at = now(), credited = 0
    WHERE id = ${grantId}::uuid AND redeemed_at IS NULL AND retired_at IS NULL AND expires_at > now()
    RETURNING issued_at
  `)[0] as { issued_at: Date | string } | undefined;
  if (!claimed) {
    const why = (await db`
      SELECT CASE WHEN redeemed_at IS NOT NULL THEN 'used' WHEN retired_at IS NOT NULL THEN 'retired' ELSE 'expired' END AS r
      FROM offline_grants WHERE id = ${grantId}::uuid
    `)[0] as { r?: string } | undefined;
    return { ok: false, reason: why?.r ?? "used" };
  }
  const issuedAt = new Date(claimed.issued_at).toISOString();

  // P568: take the kid's online clock (children.last_credit_at) for this sync, in ONE statement, right after the grant
  // is claimed and before anything is measured. The old value is kept, and the clock is moved to now(), so a
  // concurrent online saveProgressCore on another book sees "just credited" and cannot be paid again for the same
  // elapsed window (before, the clock was only read here and only moved once progress.max_advanced_at was written,
  // which left a gap). The measurement below uses the kept old value (held_from), exactly as it used the live column.
  // The online clock itself is put back at the end (see the restore below), so the online rules are unchanged.
  const held = (await db`
    UPDATE children c
    SET last_credit_at = GREATEST(COALESCE(c.last_credit_at, '-infinity'::timestamptz), now())
    FROM (SELECT id, last_credit_at AS prev FROM children WHERE id = ${childId}::uuid FOR UPDATE) o
    WHERE c.id = o.id
    RETURNING o.prev::text AS prev, c.last_credit_at::text AS held
  `)[0] as { prev: string | null; held: string } | undefined;
  const heldFrom = held?.prev ?? null;
  const heldToken = held?.held ?? null;

  const serverTotal = await ensureBookLocationCount(bookId);
  const prior = (await db`
    SELECT max_location FROM progress WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid LIMIT 1
  `)[0] as { max_location: number } | undefined;
  const previousMax = Number(prior?.max_location ?? 0);
  const floorMax = Math.max(0, Math.floor(input.maxLocation));
  const target = serverTotal != null && serverTotal > 0 ? Math.min(floorMax, serverTotal - 1) : floorMax;
  const want = Math.min(Math.max(0, target - previousMax), OFFLINE_CREDIT.perGrant);

  // The day's allowance and the kid's OFFLINE clock live on one row per kid per New York day and are claimed together
  // with one compare-and-set, so two devices syncing at once can never both spend the same minutes or allowance.
  // The window starts at the later of the grant's issue time and the end of the last offline credit (any day).
  // P268: and no earlier than the kid's last ONLINE credit (children.last_credit_at, the online clock that progress.ts
  // keeps; only read here), so minutes already paid online are never paid again offline.
  let paid = 0;
  if (want > 0) {
    await db`
      INSERT INTO offline_credit_days (child_id, day, credited)
      VALUES (${childId}::uuid, (now() AT TIME ZONE 'America/New_York')::date, 0)
      ON CONFLICT (child_id, day) DO NOTHING
    `;
    for (let attempt = 0; attempt < 8 && paid === 0; attempt++) {
      const st = (await db`
        WITH d AS (
          SELECT credited, clock_at FROM offline_credit_days
          WHERE child_id = ${childId}::uuid AND day = (now() AT TIME ZONE 'America/New_York')::date
        ), w AS (
          SELECT GREATEST(${issuedAt}::timestamptz,
                          (SELECT max(clock_at) FROM offline_credit_days WHERE child_id = ${childId}::uuid),
                          ${heldFrom}::timestamptz) AS start
        )
        SELECT d.credited, d.clock_at::text AS token, w.start::text AS start,
               GREATEST(0, floor(extract(epoch FROM (now() - w.start)) / ${OFFLINE_CREDIT.paceSec}))::int AS by_time
        FROM d, w
      `)[0] as { credited: number; token: string | null; start: string; by_time: number } | undefined;
      if (!st) break;
      const used = Number(st.credited);
      const k = Math.min(want, Number(st.by_time), OFFLINE_CREDIT.perDay - used);
      if (k <= 0) break; // no server time since the grant, or nothing left today
      const won = await db`
        UPDATE offline_credit_days
        SET credited = credited + ${k},
            clock_at = LEAST(now(), ${st.start}::timestamptz + make_interval(secs => ${k * OFFLINE_CREDIT.paceSec}))
        WHERE child_id = ${childId}::uuid AND day = (now() AT TIME ZONE 'America/New_York')::date
          AND credited = ${used} AND clock_at::text IS NOT DISTINCT FROM ${st.token}
        RETURNING credited
      `;
      if (won[0]) paid = k; // else another sync moved first: measure again
    }
  }

  const nextTotal = serverTotal != null && serverTotal > 0 ? serverTotal : 0;
  const cfi = input.currentCfi ?? null;
  await db`
    INSERT INTO progress (child_id, book_id, max_location, total_locations, current_cfi, max_advanced_at, updated_at)
    VALUES (${childId}::uuid, ${bookId}::uuid, 0, ${nextTotal}, ${cfi}, now(), now())
    ON CONFLICT (child_id, book_id) DO NOTHING
  `;
  const upd = (await db`
    UPDATE progress p SET
      max_location = GREATEST(p.max_location, LEAST(${target}, p.max_location + ${paid})),
      total_locations = GREATEST(p.total_locations, ${nextTotal}),
      current_cfi = COALESCE(${cfi}, p.current_cfi),
      max_advanced_at = CASE WHEN LEAST(${target}, p.max_location + ${paid}) > p.max_location THEN now() ELSE p.max_advanced_at END,
      updated_at = now()
    FROM (
      SELECT child_id, book_id, max_location AS old_max FROM progress
      WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
      FOR UPDATE
    ) o
    WHERE p.child_id = o.child_id AND p.book_id = o.book_id
    RETURNING o.old_max, p.max_location AS new_max
  `)[0] as { old_max: number; new_max: number } | undefined;
  const oldMax = Number(upd?.old_max ?? previousMax);
  const newMax = Number(upd?.new_max ?? previousMax);
  const credited = Math.max(0, newMax - oldMax);
  await db`UPDATE offline_grants SET credited = ${credited} WHERE id = ${grantId}::uuid`;
  if (credited < paid) {
    // A concurrent save already moved the spot to the claimed place: give back the allowance not used.
    await db`
      UPDATE offline_credit_days SET credited = GREATEST(0, credited - ${paid - credited})
      WHERE child_id = ${childId}::uuid AND day = (now() AT TIME ZONE 'America/New_York')::date
    `;
  }
  // P568: give the online clock back its old value, unless an online save moved it meanwhile (then that save's value
  // stays). progress.max_advanced_at, written above when this sync credited, is what keeps later online saves from
  // re-using the offline time, exactly as before P568.
  if (held) {
    await db`
      UPDATE children
      SET last_credit_at = ${heldFrom}::timestamptz
      WHERE id = ${childId}::uuid AND last_credit_at::text IS NOT DISTINCT FROM ${heldToken}
    `;
  }
  await recordPages({ childId, bookId, previousMax: oldMax, newMax });
  return { ok: true, credited, unlocked: await checkUnlocks(childId, bookId) };
}
