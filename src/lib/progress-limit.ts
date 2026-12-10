import { claimAttempts, pruneOldAttempts } from "./rate-limit";

/**
 * P251: a cap on reading-save REQUESTS per kid (/api/progress and the saveProgress action). Credit is unchanged:
 * the pace rules in progress.ts (not touched) still decide what counts. This only stops a script from posting
 * saves in a tight loop, each of which runs the full save and unlock check.
 *
 * The reader saves 400 ms after the last page turn (one save per pause, however fast the turns), 1 s after a
 * credit tick, once when the book opens, and sends one beacon when the tab is hidden or closed. The page-counting
 * harness (prompts/193-p251-harness/rate-p251.mjs, the real reader.tsx) measured the worst single tab at 1,423
 * requests in 10 minutes: a page clicked exactly every 401 ms for 12 minutes; at one page a second it is about 600.
 * Since each turn makes at most one save, several tabs together can only add up to the kid's own click rate.
 * P253 (Matt): tightened from 6,000 to 3,000 in 10 minutes (5 a second, sustained for 10 minutes), still over
 * twice the worst single tab, so honest reading never reaches it, and a loop is stopped twice as soon.
 * Over the cap a request is answered softly (the action returns no unlocks, the beacon route answers 429, which
 * sendBeacon ignores) and nothing is saved; the next accepted save carries the same furthest spot.
 * If the limiter itself fails, the save goes through (a database hiccup must not stop reading).
 */
export const PROGRESS_SAVE_LIMIT = { max: 3000, windowSeconds: 600 };

/** Share of accepted saves that also clear limiter rows older than a day (sign-ins do the same at 10%). */
const PRUNE_SHARE = 0.02;

export async function allowProgressSave(childId: string): Promise<boolean> {
  try {
    const claim = await claimAttempts([{ key: `progress:${childId}`, ...PROGRESS_SAVE_LIMIT }]);
    if (claim.over) {
      console.error("progress save limit reached", childId);
      return false;
    }
    if (Math.random() < PRUNE_SHARE) await pruneOldAttempts(true);
    return true;
  } catch (err) {
    console.error("progress save limit check failed", err instanceof Error ? err.message : err);
    return true;
  }
}
