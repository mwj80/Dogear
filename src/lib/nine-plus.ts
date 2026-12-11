/**
 * P321: one 9+-safe catalog rule (Matt, Dec 11 2026: "filter the shop for kids under 13 everywhere, filter the iPhone
 * app's shop for everyone, and file 9+").
 *
 * The shop only lists the curated titles below (an allow-list, so anything new or imported from Project Gutenberg is
 * out until someone decides it is fine), and never the Horror genre. Reasons per title are in
 * prompts/274-p321-nine-plus.md. A title is out when its text or story has realistic violence, alcohol/tobacco/drug use,
 * horror or fear themes, mature themes, or slurs/profanity, and when we are unsure. Fantasy violence and weapons at
 * the "infrequent" level are fine for 9+.
 *
 * Where it applies (the "filtered" shop):
 *  - the LitLoot iPhone app (user agent contains LitLootApp/<n>), for everyone, parents included;
 *  - kids under 13 on the web and in the app. A kid is under 13 unless a stored age of 13 or more says otherwise
 *    (teen self sign-ups store an age; for kids a parent adds, the age is optional (P322): blank counts as under 13).
 * A parent or a teen on the regular web keeps the full shop. Books already in a family's library are never touched.
 * Safe to import from server and client code.
 */
import { GUTENBERG_CLASSICS } from "./gutenberg-classics";

export const NINE_PLUS_SLUGS = [
  "alice",
  "looking-glass",
  "oz",
  "little-women",
  "pride",
  "secret-garden",
  "nancy-old-clock",
  "nancy-lilac-inn",
  "bobbsey-home",
  "bobbsey-keeping-house"
] as const;

const SAFE = new Set<string>(NINE_PLUS_SLUGS);

/** True for a curated title that is fine for 9+ (never an imported Gutenberg book, never Horror). */
export function isNinePlusSafe(book: { slug?: string | null; genre?: string | null }): boolean {
  return SAFE.has(String(book.slug ?? "")) && String(book.genre ?? "").trim().toLowerCase() !== "horror";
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

/** The genres that at least one 9+-safe title has (P322: the filtered shop's genre box lists only these, so no choice is empty). */
export const NINE_PLUS_GENRES: readonly string[] = [
  ...new Set(GUTENBERG_CLASSICS.filter((b) => (NINE_PLUS_SLUGS as readonly string[]).includes(b.slug)).map((b) => b.genre))
];

/** Genres a filtered shop offers in its genre box: only those with a 9+-safe title (never Horror). */
export function shopGenres(all: readonly string[], filtered: boolean): string[] {
  return filtered ? all.filter((g) => NINE_PLUS_GENRES.includes(g) && g !== "Horror") : [...all];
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
export const APP_SHOP_NOTE = "More classics for older readers are available at app.litloot.us.";
/** Note on a kid's shop for kids under 13 on the web. */
export const UNDER_13_SHOP_NOTE = "This shop shows books chosen for readers under 13.";
