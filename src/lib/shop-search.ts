/**
 * P596: kid shop search matching. Display/search only; no purchase or money logic.
 * Accents are folded, apostrophes and quote marks are dropped (so "alice's", "alice’s" and "alices" agree),
 * case is ignored. Other punctuation still splits words, as the older search did.
 */

const QUOTES = /[\u0027\u2018\u2019\u201a\u201b\u2032\u02bc\u0060\u00b4\u02b9\u02bb\u02bd\u2035]/g;

/** Lowercase, fold accents, drop apostrophes/quotes, turn other punctuation into spaces. */
export function normalizeShopSearch(text: string): string {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(QUOTES, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** True when the book matches the query. Empty query matches everything.
 *  A match is the whole normalized query inside title, author or series, or every query word
 *  appearing in one of those (the older "every word" rule), now including the series name. */
export function shopBookMatches(
  query: string,
  book: { title: string; author: string; series?: string | null }
): boolean {
  const raw = String(query ?? "").trim();
  if (!raw) return true;
  const q = normalizeShopSearch(raw);
  // A search that is only punctuation (for example "%") keeps the older literal match.
  if (!q) {
    const literal = raw.toLowerCase();
    return [book.title, book.author, book.series || ""].some((part) => String(part).toLowerCase().includes(literal));
  }
  const text = normalizeShopSearch([book.title, book.author, book.series || ""].join(" "));
  const phrase = q.replace(/\s+/g, " ");
  if (text.includes(phrase)) return true;
  const words = phrase.split(" ").filter(Boolean);
  return words.length > 0 && words.every((w) => text.includes(w));
}
