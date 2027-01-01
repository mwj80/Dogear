import { clip, oneLine } from "@/lib/form-text";

/**
 * P596/P597: kid shop search matching. Display/search only; no purchase or money logic.
 * The live filter and the submitted server search both use shopBookMatches.
 * Accents and special letters are folded, apostrophes and quote marks are dropped, case is ignored.
 * Combining marks that distinguish letters in other scripts (Japanese, Hindi, ...) stay part of the word.
 */

const QUOTES = /[\u0027\u2018\u2019\u201a\u201b\u2032\u02bc\u0060\u00b4\u02b9\u02bb\u02bd\u2035]/g;
const INVISIBLE = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const POSSESSIVE = /['\u2018\u2019\u201a\u201b\u2032\u02bc\u0060\u00b4\u02b9\u02bb\u02bd\u2035][sS](?![\p{L}\p{N}])/gu;

export type ShopSearchBook = {
  title: string;
  author: string;
  series?: string | null;
  series_number?: number | null;
};

/** The same cleanup and 100-character cap for both searches. */
export function cleanShopQuery(raw: unknown): string {
  return clip(oneLine(raw), 100);
}

/** Lowercase, fold accents and special letters, drop invisible characters and apostrophes/quotes. */
export function normalizeShopSearch(text: string): string {
  return String(text ?? "")
    .replace(INVISIBLE, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/[ıİ]/g, "i")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(QUOTES, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .normalize("NFC");
}

/** Find q without splitting a letter from its combining mark (for example Hindi vowel signs). */
function findWhole(text: string, q: string, from = 0): number {
  let i = text.indexOf(q, from);
  while (i >= 0) {
    const end = i + q.length;
    const next = end < text.length ? String.fromCodePoint(text.codePointAt(end)!) : "";
    const startsOnMark = /^\p{M}/u.test(q) && i > 0 && text[i - 1] !== " ";
    if (!startsOnMark && !/^\p{M}/u.test(next)) return i;
    i = text.indexOf(q, i + 1);
  }
  return -1;
}

function seriesNumber(book: ShopSearchBook): string {
  return book.series && book.series_number ? String(book.series_number) : "";
}

/** True when normalized query q is inside the book. A series number counts only as a whole number,
 *  so "Nancy Drew #1" does not find book 12 because "12" starts with "1". */
function contains(book: ShopSearchBook, q: string, posBase: string): boolean {
  if (findWhole(posBase, q) >= 0) return true;
  const num = seriesNumber(book);
  if (!num) return false;
  const full = posBase ? posBase + " " + num : num;
  const startNum = full.length - num.length;
  let from = 0;
  while (from <= full.length) {
    const i = findWhole(full, q, from);
    if (i < 0) return false;
    const end = i + q.length;
    if (end <= startNum || (i <= startNum && end === full.length)) return true;
    from = i + 1;
  }
  return false;
}

function matchesNormalized(book: ShopSearchBook, q: string, base: string): boolean {
  if (contains(book, q, base)) return true;
  const words = q.split(" ").filter(Boolean);
  return words.length > 0 && words.every((w) => contains(book, w, base));
}

/** True when the book matches the query. Empty query matches everything.
 *  A match is the whole normalized query, or every query word, in the title, author, series name or series number.
 *  A possessive such as "Twain's" also matches the name itself ("Twain"). */
export function shopBookMatches(query: string, book: ShopSearchBook): boolean {
  const raw = cleanShopQuery(query);
  if (!raw) return true;
  const q = normalizeShopSearch(raw);
  // A search that is only punctuation (for example "%") keeps the older literal match.
  const hasWord = /[\p{L}\p{N}]/u.test(raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(QUOTES, ""));
  if (!q || !hasWord || !/[\p{L}\p{N}]/u.test(q)) {
    const literal = raw.toLowerCase();
    return [book.title, book.author, book.series || ""].some((part) => String(part).toLowerCase().includes(literal));
  }
  const base = normalizeShopSearch([book.title, book.author, book.series || ""].join(" "));
  if (matchesNormalized(book, q, base)) return true;
  const withoutPossessive = normalizeShopSearch(raw.replace(INVISIBLE, "").replace(POSSESSIVE, ""));
  if (withoutPossessive && withoutPossessive !== q && /[\p{L}\p{N}]/u.test(withoutPossessive)) {
    return matchesNormalized(book, withoutPossessive, base);
  }
  return false;
}
