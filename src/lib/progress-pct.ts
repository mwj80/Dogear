/** Percent of a book read, for display. progress.max_location is a 0-based location index and
 *  total_locations is a count, so the last location is max = total - 1 and counts as 100%.
 *  Same finish rule as bookIsFinished in book-locations.ts (that file is server only, so this
 *  copy has no imports and works in any component). Never shows 100 before the last location,
 *  and shows 0 until the kid has moved past the first location. */
export function bookPercent(max: number, total: number): number {
  if (!Number.isFinite(max) || !Number.isFinite(total) || total <= 0) return 0;
  if (max >= total - 1) return 100;
  if (max <= 0) return 0;
  return Math.min(99, Math.max(1, Math.round((max / (total - 1)) * 100)));
}

/** Display-only "N%" for a book. Empty when the length is not known, so we never show "N / ?". */
export function bookPercentLabel(max: number, total: number): string {
  if (!Number.isFinite(total) || total <= 0) return "";
  return `${bookPercent(max, total)}%`;
}

/** Display-only progress for a goal. Finish-the-book uses a percent so the estimated book
 *  length is never shown. Page and day targets keep "N / M" (the criteria, not a book total). */
export function goalProgressLabel(kind: string, current: number, total: number): string {
  if (kind === "finish_book") {
    return bookPercentLabel(current, total) || (current > 0 ? "in progress" : "not started");
  }
  if (!Number.isFinite(total) || total <= 0) return "";
  const n = Math.min(Math.max(0, Number(current) || 0), total);
  return `${n} / ${total}`;
}
