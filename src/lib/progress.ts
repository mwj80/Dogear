import { sql } from "./db";
import { checkUnlocks } from "./check-unlocks";
import { recordPages } from "./page-log";
import { ensureBookLocationCount } from "./book-locations";

/** M1: locations a save may credit when there is no time baseline to measure from. */
const FIRST_SAVE_ALLOWANCE = 5;
/**
 * P125: a single save may not credit a whole idle stretch at once. The reader saves on every page
 * turn and credits at most 2-3 locations per save, so a save that comes after a gap (no save of this
 * book for COLD_GAP_SEC) is treated like a first save (FIRST_SAVE_ALLOWANCE), and a save in a warm
 * session may credit at most what the time since the previous save pays for plus WARM_SLACK.
 * The long-run pace is still 1 location per 16 s from the last advance (below); this only stops one
 * request after a long idle from collecting the 600 s of pace (37 locations) in one go.
 */
const COLD_GAP_SEC = 180;
const WARM_SLACK = 2;

export async function saveProgressCore(input: {
  childId: string;
  bookId: string;
  maxLocation: number;
  totalLocations: number;
  currentCfi?: string;
}) {
  if (!Number.isFinite(input.maxLocation)) return [];
  // Accept the client totalLocations shape, but do not trust it as the book length.
  if (!Number.isFinite(input.totalLocations)) return [];

  const db = sql();

  const owns = await db`
    SELECT 1 FROM kid_books
    WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
    LIMIT 1
  `;
  if (!owns[0]) return [];

  const serverTotal = await ensureBookLocationCount(input.bookId);

  const prior = await db`
    SELECT max_location, total_locations, max_advanced_at, updated_at
    FROM progress
    WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
    LIMIT 1
  `;
  const previousMax = Number(
    (prior[0] as { max_location: number } | undefined)?.max_location ?? 0
  );
  const storedTotal = Number(
    (prior[0] as { total_locations?: number } | undefined)?.total_locations ?? 0
  );
  const row = prior[0] as
    | { max_advanced_at?: Date | string | null; updated_at?: Date | string | null }
    | undefined;
  // updated_at is refreshed by every save, so it is not a safe baseline. A row with no
  // max_advanced_at (saved before that column existed) is treated like a first save below.
  const baseline = row?.max_advanced_at ?? null;
  const hasPrior = Boolean(prior[0]);
  // Server length is canonical. Never raise from a client total, and never
  // keep a spoofed tiny total below the server count. Unknown length stays 0
  // so finish-book cannot unlock.
  const floorMax = Math.max(0, Math.floor(input.maxLocation));
  const clamped = serverTotal != null && serverTotal > 0
    ? Math.min(floorMax, serverTotal - 1)
    : floorMax;
  const elapsedSec = baseline
    ? Math.min(600, Math.max(0, (Date.now() - new Date(baseline).getTime()) / 1000))
    : 0;
  // 16 s per location is 50% slack over the 24 s client budget.
  // M1: a save with no time baseline (a brand-new row, or an old row with no max_advanced_at) used
  // to be allowed a flat 20 locations, so one forged request met a 20-page paid goal at once. The
  // reader's real first save is 0-2 locations, so the allowance is small. Later saves are paced by
  // elapsed time as before, so a slow first save only delays the credit, it never loses it.
  const lastSaveAt = row?.updated_at ?? null;
  const sinceSaveSec = lastSaveAt
    ? Math.max(0, (Date.now() - new Date(lastSaveAt).getTime()) / 1000)
    : Number.POSITIVE_INFINITY;
  const burstCap =
    sinceSaveSec > COLD_GAP_SEC ? FIRST_SAVE_ALLOWANCE : Math.floor(sinceSaveSec / 16) + WARM_SLACK;
  const allowedJump = hasPrior
    ? baseline
      ? Math.min(Math.floor(elapsedSec / 16), burstCap)
      : FIRST_SAVE_ALLOWANCE
    : FIRST_SAVE_ALLOWANCE;
  // M2: the pace above is per book, so a script could post progress for many books at once and
  // multiply the credit. The child as a whole earns at most one location per 16 s, measured from
  // the last time ANY of their books advanced. A book that has not moved (max_location 0) is not an
  // advance. With no advance anywhere yet there is nothing to measure from.
  // P124: the clock is read from children.last_credit_at as well as from the books, and a save that
  // would credit claims the clock with a compare-and-set on that value. Two saves racing from
  // different books both used to read the same old clock and both credit; now only the one that
  // moves the clock credits, and the other re-reads the new clock (which says "just credited") and
  // gets nothing this time. Its credit is delayed, not lost: the client sends its max again.
  const readClock = async () => {
    const rows = await db`
      SELECT c.last_credit_at::text AS token,
             GREATEST(
               c.last_credit_at,
               (SELECT max(max_advanced_at) FROM progress WHERE child_id = c.id AND max_location > 0)
             ) AS at
      FROM children c
      WHERE c.id = ${input.childId}::uuid
    `;
    const r = rows[0] as { token?: string | null; at?: Date | string | null } | undefined;
    return { token: r?.token ?? null, at: r?.at ?? null, found: Boolean(r) };
  };
  let capped = previousMax;
  for (let attempt = 0; attempt < 3; attempt++) {
    const clock = await readClock();
    const childJump = clock.at
      ? Math.floor(
          Math.min(600, Math.max(0, (Date.now() - new Date(clock.at).getTime()) / 1000)) / 16
        )
      : Number.POSITIVE_INFINITY;
    capped = Math.min(clamped, previousMax + Math.min(allowedJump, childJump));
    if (capped <= previousMax) break; // nothing to credit, so nothing to claim
    if (!clock.found) break; // no child row to claim on (not reachable through kid_books)
    const claimed = await db`
      UPDATE children SET last_credit_at = now()
      WHERE id = ${input.childId}::uuid
        AND last_credit_at::text IS NOT DISTINCT FROM ${clock.token}
      RETURNING 1 AS ok
    `;
    if (claimed[0]) break;
    capped = previousMax; // lost the race: re-read the clock and try again
  }
  // Persist the server length (GREATEST in the UPDATE raises a 0 or a spoof
  // up to it and never lowers a stored total that already matches). Unknown
  // length stays 0 so finish-book cannot unlock.
  const nextTotal = serverTotal != null && serverTotal > 0 ? serverTotal : 0;

  const cfi = input.currentCfi ?? null;
  const ins = await db`
    INSERT INTO progress (child_id, book_id, max_location, total_locations, current_cfi, max_advanced_at, updated_at)
    VALUES (
      ${input.childId}::uuid,
      ${input.bookId}::uuid,
      ${capped},
      ${nextTotal},
      ${cfi},
      now(),
      now()
    )
    ON CONFLICT (child_id, book_id) DO NOTHING
    RETURNING max_location
  `;

  let oldMax: number;
  let newMax: number;
  if (ins[0]) {
    oldMax = 0;
    newMax = Number((ins[0] as { max_location?: number }).max_location ?? capped);
  } else {
    const upd = await db`
      UPDATE progress p SET
        max_location = GREATEST(p.max_location, ${capped}),
        total_locations = GREATEST(p.total_locations, ${nextTotal}),
        current_cfi = COALESCE(${cfi}, p.current_cfi),
        max_advanced_at = CASE WHEN ${capped} > p.max_location OR p.max_advanced_at IS NULL THEN now() ELSE p.max_advanced_at END,
        updated_at = now()
      FROM (
        SELECT child_id, book_id, max_location AS old_max
        FROM progress
        WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
        FOR UPDATE
      ) o
      WHERE p.child_id = o.child_id AND p.book_id = o.book_id
      RETURNING o.old_max, p.max_location AS new_max
    `;
    oldMax = Number((upd[0] as { old_max?: number } | undefined)?.old_max ?? previousMax);
    newMax = Number((upd[0] as { new_max?: number } | undefined)?.new_max ?? capped);
  }

  await recordPages({
    childId: input.childId,
    bookId: input.bookId,
    previousMax: oldMax,
    newMax
  });

  return checkUnlocks(input.childId, input.bookId);
}
