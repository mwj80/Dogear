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
  await assertKidAccess(input.childId);

  if (!UUID.test(input.childId) || !UUID.test(input.bookId)) return [];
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
    SELECT max_location, total_locations, updated_at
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
  const updatedAt = (prior[0] as { updated_at?: Date | string } | undefined)?.updated_at;
  const elapsedSec = updatedAt
    ? Math.max(0, (Date.now() - new Date(updatedAt).getTime()) / 1000)
    : 60;
  const allowedJump = Math.max(1, Math.ceil(elapsedSec / 3));
  const capped = Math.min(clamped, previousMax + allowedJump);
  const nextTotal = Math.max(total, storedTotal);

  await db`
    INSERT INTO progress (child_id, book_id, max_location, total_locations, current_cfi, updated_at)
    VALUES (
      ${input.childId}::uuid,
      ${input.bookId}::uuid,
      ${capped},
      ${nextTotal},
      ${input.currentCfi ?? null},
      now()
    )
    ON CONFLICT (child_id, book_id) DO UPDATE SET
      max_location = GREATEST(progress.max_location, EXCLUDED.max_location),
      total_locations = GREATEST(progress.total_locations, EXCLUDED.total_locations),
      current_cfi = COALESCE(EXCLUDED.current_cfi, progress.current_cfi),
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
