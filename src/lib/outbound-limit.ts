import { auth } from "@clerk/nextjs/server";
import { readKidSession } from "./kid-auth";
import { claimAttempts, clientIp } from "./rate-limit";

/**
 * P147: the catalog search, the "look this book up" step of adding a book, and the first download of
 * a book from Project Gutenberg all make LitLoot's server call someone else's website, and the
 * download also stores the book (up to 25 MB) in the database. Every signed-in account (a parent or
 * teacher sign-up, or a kid) could trigger any number of them. A script could get LitLoot's address
 * blocked by Gutenberg (breaking the catalog for every family) and fill the database with books.
 *
 * Each use is counted per account and per network address, with the same claim-then-verify limiter as
 * the sign-in limits, so simultaneous requests can't all slip through. Normal use is far below these
 * numbers: a book is downloaded once for everybody and kept.
 */
export type OutboundKind = "search" | "lookup" | "epub" | "file";

export const OUTBOUND_LIMITS: Record<OutboundKind, { account: number; address: number }> = {
  search: { account: 60, address: 300 },
  lookup: { account: 30, address: 150 },
  epub: { account: 20, address: 100 },
  // P249: every book file /api/epub serves (stored copy or fresh download), per hour. A reader fetches a book once per
  // open and the service worker keeps the last 8, so a kid reading all evening uses a handful; a class of 30 on one
  // school address opening several books each stays far below 1000. It stops a script pulling the same file
  // from the database thousands of times an hour.
  file: { account: 120, address: 1000 }
};

/** True when this request may call out. If the limiter itself fails, the request is allowed (a
 *  database hiccup must not take the catalog or the reader down). */
export async function allowOutbound(kind: OutboundKind): Promise<boolean> {
  try {
    let actor = "anon";
    try {
      const { userId } = await auth();
      if (userId) actor = `u:${userId}`;
    } catch {
      // not a signed-in parent or teacher
    }
    if (actor === "anon") {
      const kid = await readKidSession();
      if (kid) actor = `k:${kid}`;
    }
    const l = OUTBOUND_LIMITS[kind];
    const claim = await claimAttempts([
      { key: `out:${kind}:${actor}`, max: l.account, windowSeconds: 3600 },
      { key: `outip:${kind}:${await clientIp()}`, max: l.address, windowSeconds: 3600 }
    ]);
    return !claim.over;
  } catch (err) {
    console.error("outbound limit check failed", err instanceof Error ? err.message : err);
    return true;
  }
}
