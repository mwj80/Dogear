/**
 * P96: reader hints. Pure, read-only derivations of values the reader already tracks.
 * Nothing here feeds back into credit, saves or the allowance.
 */

export const HINT_SLOW = "Slow down a little — pages count when you read them";
export const HINT_AHEAD = "You're ahead of your counted pages. Go back a few pages, then close and reopen the book to keep earning.";
export const HINT_REREAD =
  "Re-reading doesn't earn pages. Keep reading forward to new pages, or close and reopen the book to count from where you are.";

/** The re-reading stall must last this long (a few 2 s ticks) before it is shown, so a single step back is not flagged. */
export const REREAD_AFTER_MS = 8000;

/** P165: shown once the kid has gone back far enough but credit is still stopped for this visit. */
export const HINT_FAR_ENOUGH = "That's far enough. Close and reopen the book to keep earning.";

/** P165: the far-ahead hint with a page count. Falls back to HINT_AHEAD when the count is unknown. */
export function aheadText(pagesBack: number | null): string {
  if (pagesBack == null || !Number.isFinite(pagesBack) || pagesBack < 1) return HINT_AHEAD;
  const n = Math.round(pagesBack);
  return `You're ahead of your counted pages. Go back about ${n === 1 ? "1 more page" : `${n} more pages`}, then close and reopen the book to keep earning.`;
}

export type HintKind = "" | "ahead" | "reread" | "back";

/**
 * P165: reader pages to go back so the screen is within `window` locations of the credited spot,
 * where a reopened book earns again. Read-only: it only uses values the reader already has.
 * - 0 when the screen is already in range.
 * - Exact when this visit saw the first page of the first location past the range
 *   (`firstPageOutside`, from page turns since the last re-flow): the pages from there to here.
 * - Otherwise estimated from the measured screens per location (`spl`), rounded up.
 * - null when neither is known (screens per location not measured yet), so the caller keeps the
 *   old wording without a number.
 */
export function pagesToGoBack(i: {
  viewLoc: number;
  credited: number;
  window: number;
  page: number;
  firstPageOutside?: number | null;
  spl: number | null;
}): number | null {
  if (!Number.isFinite(i.viewLoc) || i.viewLoc < 0 || !Number.isFinite(i.credited)) return null;
  const over = i.viewLoc - (i.credited + i.window);
  if (over <= 0) return 0;
  const fp = i.firstPageOutside;
  if (fp != null && Number.isFinite(fp) && Number.isFinite(i.page) && i.page >= fp) return i.page - fp + 1;
  if (i.spl == null || !Number.isFinite(i.spl) || i.spl <= 0) return null;
  return Math.max(1, Math.ceil(over * i.spl));
}

/**
 * P165: which far-ahead hint applies, and its page count. Display only.
 * - Far ahead: "ahead", with the pages to go back (null = no number).
 * - Not far ahead, but credit is stalled and new text further on would be far ahead (so reading
 *   forward cannot earn): still past the reopen range -> "ahead" with a count; in range -> "back".
 * - P166: not far ahead any more, but this visit was far ahead (`wasAhead`): the kid is paging
 *   back. Still more than `window` locations past the credited spot -> "ahead" with the count, so
 *   it counts down as they go back; in range -> "back". This does not depend on the allowance,
 *   which fast paging refills.
 * - Otherwise "" (the caller's other hints apply).
 */
export function aheadHint(i: {
  farAhead: boolean;
  stalled: boolean;
  wasAhead?: boolean;
  viewLoc: number;
  credited: number;
  windowFrom: number;
  furthest: number;
  window: number;
  page: number;
  firstPageOutside?: number | null;
  spl: number | null;
}): { kind: HintKind; pagesBack: number | null } {
  const back = pagesToGoBack(i);
  if (i.farAhead) return { kind: "ahead", pagesBack: back === 0 ? null : back };
  if (i.wasAhead && i.viewLoc >= 0) {
    if (back === 0) return { kind: "back", pagesBack: 0 };
    return { kind: "ahead", pagesBack: back };
  }
  const forwardBlocked = i.furthest - i.windowFrom >= i.window;
  if (i.stalled && forwardBlocked && i.viewLoc >= 0) {
    if (back === 0) return { kind: "back", pagesBack: 0 };
    return { kind: "ahead", pagesBack: back };
  }
  return { kind: "", pagesBack: null };
}

/**
 * True when the kid is on text below the furthest point reached this visit and the reading-time
 * allowance (refilled only by reaching new text) is empty, with nothing banked to spend.
 * Reading like this earns nothing until new text is reached or the book is reopened.
 */
export function rereadStalled(i: { viewLoc: number; furthest: number; allowanceMs: number; affordable: number }) {
  return i.viewLoc >= 0 && i.viewLoc < i.furthest && i.allowanceMs <= 0 && i.affordable <= 0;
}

/** One hint at a time: far ahead first (it stops all credit), then the re-reading stall, then slow down. */
export function pickHint(kind: HintKind, slow: boolean, pagesBack: number | null = null): string {
  if (kind === "ahead") return aheadText(pagesBack);
  if (kind === "back") return HINT_FAR_ENOUGH;
  if (kind === "reread") return HINT_REREAD;
  return slow ? HINT_SLOW : "";
}

/**
 * "Counted: 7 of 20" for the nearest active page goal, else the pages counted today.
 * P168 (display only): `done` is a page goal finished during this visit; its full count is shown
 * ("Counted: 25 of 25 ✓") until the reader clears it. `afterGoal` labels what comes next, so the
 * line does not seem to drop: "Next goal: 6 of 30", or "Goal reached ✓ · Counted today: 7 pages".
 */
export function countedText(
  goal: { current: number; target: number } | null,
  todayPages: number,
  opts: { done?: { target: number } | null; afterGoal?: boolean } = {}
) {
  if (opts.done && opts.done.target > 0) return `Counted: ${opts.done.target} of ${opts.done.target} \u2713`;
  if (goal) return opts.afterGoal ? `Next goal: ${goal.current} of ${goal.target}` : `Counted: ${goal.current} of ${goal.target}`;
  const n = Math.max(0, Math.floor(todayPages));
  const today = `Counted today: ${n === 1 ? "1 page" : `${n} pages`}`;
  return opts.afterGoal ? `Goal reached \u2713 \u00b7 ${today}` : today;
}

/** P437 (Matt, Dec 13): display only. The kid is on a spot at or below the counted spot, so this screen earns
 * nothing more until they go on to new pages. Not at the very end of the book, where there is nowhere to go. */
export const HINT_ALREADY_READ = "You\u2019ve already read this part \u2014 keep going to earn more pages.";
export function alreadyReadPart(i: { atLoc: number; credited: number; locTotal: number; pagesReady: boolean }) {
  if (!i.pagesReady || !(i.locTotal > 1)) return false;
  if (!Number.isFinite(i.atLoc) || !Number.isFinite(i.credited) || i.atLoc < 0) return false;
  // P442 (Matt, Dec 14): hidden until the kid has read past the start, so a book opened at the very start
  // (counted spot still 0) does not say "already read" before any real progress.
  if (!(i.credited > 0)) return false;
  return i.atLoc <= i.credited && i.atLoc < i.locTotal - 1;
}

/**
 * P590: display only. Kid-friendly wording for the reader's progress line, with the same numbers as countedText.
 * "32 of 50 pages toward Movie night", "50 of 50 pages toward Movie night ✓", "Next goal: 6 of 30 pages toward Ice cream",
 * "5 pages read today", "Goal reached ✓ · 5 pages read today".
 */
export function kidCountedText(
  goal: { current: number; target: number; face?: string } | null,
  todayPages: number,
  opts: { done?: { target: number; face?: string } | null; afterGoal?: boolean } = {}
) {
  const toward = (face?: string) => (face ? " toward " + face : "");
  // P593: "page" when the target is 1.
  const pagesWord = (t: number) => (t === 1 ? " page" : " pages");
  if (opts.done && opts.done.target > 0) {
    const t = opts.done.target;
    return t + " of " + t + pagesWord(t) + toward(opts.done.face) + " \u2713";
  }
  if (goal) {
    const line = goal.current + " of " + goal.target + pagesWord(goal.target) + toward(goal.face);
    return opts.afterGoal ? "Next goal: " + line : line;
  }
  const n = Math.max(0, Math.floor(todayPages));
  const today = (n === 1 ? "1 page" : n + " pages") + " read today";
  return opts.afterGoal ? "Goal reached \u2713 \u00b7 " + today : today;
}
