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
  if (!Number.isFinite(input.totalLocations) || input.totalLocations < 10) return [];

  const db = sql();

  const owns = await db`
    SELECT 1 FROM kid_books
    WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
    LIMIT 1
  `;
  if (!owns[0]) return [];

  const total = Math.max(10, Math.floor(input.totalLocations));
  const clamped = Math.max(0, Math.min(Math.floor(input.maxLocation), total - 1));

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

  const result = await db`
    WITH old AS (
      SELECT max_location FROM progress
      WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
      FOR UPDATE
    ),
    up AS (
      INSERT INTO progress (child_id, book_id, max_location, total_locations, current_cfi, max_advanced_at, updated_at)
      VALUES (
        ${input.childId}::uuid,
        ${input.bookId}::uuid,
        ${capped},
        ${nextTotal},
        ${input.currentCfi ?? null},
        now(),
        now()
      )
      ON CONFLICT (child_id, book_id) DO UPDATE SET
        max_location = GREATEST(progress.max_location, EXCLUDED.max_location),
        total_locations = GREATEST(progress.total_locations, EXCLUDED.total_locations),
        current_cfi = COALESCE(EXCLUDED.current_cfi, progress.current_cfi),
        max_advanced_at = CASE
          WHEN EXCLUDED.max_location > progress.max_location THEN now()
          ELSE progress.max_advanced_at
        END,
        updated_at = now()
      RETURNING max_location
    )
    SELECT up.max_location AS new_max,
           COALESCE((SELECT max_location FROM old), 0) AS old_max
    FROM up
  `;
  const newMax = Number((result[0] as { new_max?: number } | undefined)?.new_max ?? capped);
  const oldMax = Number((result[0] as { old_max?: number } | undefined)?.old_max ?? previousMax);

  await recordPages({
    childId: input.childId,
    bookId: input.bookId,
    previousMax: oldMax,
    newMax
  });

  return checkUnlocks(input.childId, input.bookId);
}
