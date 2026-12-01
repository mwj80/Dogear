"use server";

import { sql } from "@/lib/db";
import { checkUnlocks } from "@/lib/check-unlocks";
import { recordPages } from "@/lib/page-log";
import { assertKidAccess } from "@/lib/kid-auth";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveProgress(input: {
  childId: string;
  bookId: string;
  maxLocation: number;
  totalLocations: number;
  currentCfi?: string;
}) {
  if (!UUID.test(input.childId) || !UUID.test(input.bookId)) return [];
  await assertKidAccess(input.childId);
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
  const row = prior[0] as { max_advanced_at?: Date | string | null; updated_at?: Date | string | null } | undefined;
  const baseline = row?.max_advanced_at ?? row?.updated_at ?? null;
  const hasPrior = Boolean(prior[0]);
  const elapsedSec = baseline
    ? Math.max(0, (Date.now() - new Date(baseline).getTime()) / 1000)
    : 0;
  // A missing baseline must never freeze progress at 0.
  const allowedJump = hasPrior
    ? (baseline ? Math.floor(elapsedSec / 3) : 20)
    : 20;
  const capped = Math.min(clamped, previousMax + allowedJump);
  const nextTotal = Math.max(total, storedTotal);

  await db`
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
  `;

  const stored = await db`
    SELECT max_location
    FROM progress
    WHERE child_id = ${input.childId}::uuid AND book_id = ${input.bookId}::uuid
    LIMIT 1
  `;
  const newMax = Number(
    (stored[0] as { max_location: number } | undefined)?.max_location ?? capped
  );
  await recordPages({
    childId: input.childId,
    bookId: input.bookId,
    previousMax,
    newMax
  });

  return checkUnlocks(input.childId, input.bookId);
}
