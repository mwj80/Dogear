import { sql } from "./db";
import { checkUnlocks } from "./check-unlocks";
import { recordPages } from "./page-log";

export async function saveProgressCore(input: {
  childId: string;
  bookId: string;
  maxLocation: number;
  totalLocations: number;
  currentCfi?: string;
}) {
  if (!Number.isFinite(input.maxLocation)) return [];
  if (!Number.isFinite(input.totalLocations) || input.totalLocations < 10) return [];

  const db = sql();

  const owns = await db`
    SELECT 1 FROM kid_books
    WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
    LIMIT 1
  `;
  if (!owns[0]) return [];

  const clientTotal = Math.min(5000, Math.max(10, Math.floor(input.totalLocations)));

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
  const baseline = row?.max_advanced_at ?? row?.updated_at ?? null;
  const hasPrior = Boolean(prior[0]);
  // Existing rows keep their stored total; only a new row trusts the client (capped).
  const total = hasPrior && storedTotal > 0 ? storedTotal : clientTotal;
  const clamped = Math.max(0, Math.min(Math.floor(input.maxLocation), total - 1));
  const elapsedSec = baseline
    ? Math.max(0, (Date.now() - new Date(baseline).getTime()) / 1000)
    : 0;
  // 16 s per location is 50% slack over the 24 s client budget.
  const allowedJump = hasPrior
    ? baseline
      ? Math.floor(elapsedSec / 16)
      : 20
    : 20;
  const capped = Math.min(clamped, previousMax + allowedJump);
  const nextTotal = Math.max(total, storedTotal);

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
        max_advanced_at = CASE WHEN ${capped} > p.max_location THEN now() ELSE p.max_advanced_at END,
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
