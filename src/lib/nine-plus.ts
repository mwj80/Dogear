/**
 * P321/P324: one catalog rule for the "filtered" shop.
 *
 * P321 (Matt, Dec 11 2026 morning) limited the filtered shop to ten 9+-safe titles. P324 (Matt, Dec 11 2026, 9:07 AM:
 * "Please loosen your filter. If they complain about a title, we can filter it. A library has adult books in it and is
 * still an appropriate place for a child.") turned that into a BLOCK-list, SHOP_BLOCKED_SLUGS, which starts empty: the
 * filtered shop lists every curated classic (the ensureClassics set). To pull a title later, add its slug to the
 * block-list.
 *
 * What "filtered" still restricts:
 *  - full Project Gutenberg catalog search and import stay OFF in the iPhone app (user agent contains LitLootApp/<n>)
 *    and for kids under 13 on the web and in the app; 13+ kids and parents on the regular web keep it;
 *  - books imported from the full catalog (slug gutenberg-N) are not listed or addable there; only curated books are.
 * A kid is under 13 unless a stored age of 13 or more says otherwise (teen self sign-ups store an age; for kids a parent
 * adds, the age is optional (P323): blank counts as under 13).
 * Books already in a family's library are never touched.
 * Safe to import from server and client code.
 */
import { GUTENBERG_CLASSICS } from "./gutenberg-classics";

/**
 * P324: curated titles pulled from the filtered shop (the iPhone app, and kids under 13). Starts EMPTY, so every curated
 * classic shows. Add a slug here (for example "dracula") if a title has to come out after a complaint.
 */
export const SHOP_BLOCKED_SLUGS: readonly string[] = [];

const CURATED = new Set<string>(GUTENBERG_CLASSICS.map((b) => b.slug));
const BLOCKED = new Set<string>(SHOP_BLOCKED_SLUGS);

/** The curated slugs the filtered shop lists: every curated classic except the blocked ones. */
export const FILTERED_SHOP_SLUGS: readonly string[] = GUTENBERG_CLASSICS.map((b) => b.slug).filter((slug) => !BLOCKED.has(slug));

/** Kept for compatibility with the P321 name: the curated slugs the filtered shop lists. */
export const NINE_PLUS_SLUGS: readonly string[] = FILTERED_SHOP_SLUGS;

/** True for a curated classic that is not on the block-list (never an imported Gutenberg book). */
export function isNinePlusSafe(book: { slug?: string | null; genre?: string | null }): boolean {
  const slug = String(book.slug ?? "");
  return CURATED.has(slug) && !BLOCKED.has(slug);
}

/** P325: the kid shop's note for a 13+ kid whose parent has not turned on full-catalog search. */
export const KID_NO_CATALOG_NOTE = "Only the LitLoot classics shelf is listed. A parent can turn on full catalog search for you.";

/** P325: the one note the kid shop shows, or null. Under 13 always gets the under-13 note (also in the iPhone app,
 *  where the app note would point them to a web search they cannot use); a 13+ kid in the app gets the app note only
 *  when a parent allowed full-catalog search; a 13+ kid on the web without that permission gets KID_NO_CATALOG_NOTE. */
export function kidShopNote(o: { inApp: boolean; age: number | string | null | undefined; canBrowseAdult: boolean }): string | null {
  if (kidIsUnder13(o.age)) return UNDER_13_SHOP_NOTE;
  if (!o.canBrowseAdult) return KID_NO_CATALOG_NOTE;
  return o.inApp ? APP_SHOP_NOTE : null;
}

/** A kid is under 13 unless a stored age of 13 or more says otherwise (no stored age = under 13). */
export function kidIsUnder13(age: number | string | null | undefined): boolean {
  if (age === null || age === undefined || age === "") return true;
  const n = Number(age);
  return !Number.isFinite(n) || n < 13;
}

/** The user agent the iPhone app adds (see mobile/capacitor.config.ts). */
export const APP_UA_PATTERN = /\bLitLootApp\/\d+/;
export function isAppUserAgent(ua: string | null | undefined): boolean {
  return typeof ua === "string" && APP_UA_PATTERN.test(ua);
}

/** The genres that at least one listed curated title has (P322: the filtered shop's genre box lists only these, so no
 *  choice is empty; since P324 every curated title is listed unless blocked, so this hides nothing by default). */
export const NINE_PLUS_GENRES: readonly string[] = [
  ...new Set(GUTENBERG_CLASSICS.filter((b) => FILTERED_SHOP_SLUGS.includes(b.slug)).map((b) => b.genre))
];

/** Genres a filtered shop offers in its genre box: only those with a listed curated title. */
export function shopGenres(all: readonly string[], filtered: boolean): string[] {
  return filtered ? all.filter((g) => NINE_PLUS_GENRES.includes(g)) : [...all];
}

/** P322: a kid's age, as a parent may enter it. Whole number 3 to 17; blank means unknown (counts as under 13). */
export const MIN_KID_AGE = 3;
export const MAX_KID_AGE = 17;
export const KID_AGE_MESSAGE = `Enter a whole number from ${MIN_KID_AGE} to ${MAX_KID_AGE}, or leave age blank.`;
export function parseKidAge(raw: unknown): { ok: true; age: number | null } | { ok: false } {
  const t = String(raw ?? "").trim();
  if (t === "") return { ok: true, age: null };
  if (!/^\d{1,2}$/.test(t)) return { ok: false };
  const n = Number(t);
  return n >= MIN_KID_AGE && n <= MAX_KID_AGE ? { ok: true, age: n } : { ok: false };
}

/** Plain, neutral note for the iPhone app (no link, no price, no buying words: App Store 3.1). */
export const APP_SHOP_NOTE = "Search the full Gutenberg catalog at app.litloot.us.";
/** Note on a kid's shop for kids under 13 on the web. */
export const UNDER_13_SHOP_NOTE = "Full Gutenberg catalog search is for readers 13 and older.";
