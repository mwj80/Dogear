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

export type HintKind = "" | "ahead" | "reread";

/**
 * True when the kid is on text below the furthest point reached this visit and the reading-time
 * allowance (refilled only by reaching new text) is empty, with nothing banked to spend.
 * Reading like this earns nothing until new text is reached or the book is reopened.
 */
export function rereadStalled(i: { viewLoc: number; furthest: number; allowanceMs: number; affordable: number }) {
  return i.viewLoc >= 0 && i.viewLoc < i.furthest && i.allowanceMs <= 0 && i.affordable <= 0;
}

/** One hint at a time: far ahead first (it stops all credit), then the re-reading stall, then slow down. */
export function pickHint(kind: HintKind, slow: boolean): string {
  if (kind === "ahead") return HINT_AHEAD;
  if (kind === "reread") return HINT_REREAD;
  return slow ? HINT_SLOW : "";
}

/** "Counted: 7 of 20" for the nearest active page goal, else the pages counted today. */
export function countedText(goal: { current: number; target: number } | null, todayPages: number) {
  if (goal) return `Counted: ${goal.current} of ${goal.target}`;
  const n = Math.max(0, Math.floor(todayPages));
  return `Counted today: ${n === 1 ? "1 page" : `${n} pages`}`;
}
