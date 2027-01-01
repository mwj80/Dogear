import { clip, oneLine } from "@/lib/form-text";

/**
 * P596/P597/P598: kid shop search matching. Display/search only; no purchase or money logic.
 * The live filter and the submitted server search both use shopBookMatches.
 * Accents and special letters are folded, apostrophes and quote marks are dropped, case is ignored.
 * Combining marks that distinguish letters in other scripts (Japanese, Hindi, ...) stay part of the word.
 */

const QUOTES = /[\u0027\u2018\u2019\u201a\u201b\u2032\u02bc\u0060\u00b4\u02b9\u02bb\u02bd\u2035]/g;
const INVISIBLE = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const POSSESSIVE = /['\u2018\u2019\u201a\u201b\u2032\u02bc\u0060\u00b4\u02b9\u02bb\u02bd\u2035][sS](?![\p{L}\p{N}\p{M}])/gu;
const FRACTIONS = /([\u00bc-\u00be\u2150-\u215e\u2189])/u;
const HAS_FRACTION = /[\u00bc-\u00be\u2150-\u215e\u2189]/u;

/** Common contractions aren't possessives, so the search doesn't retry them without the 's. */
const CONTRACTIONS = new Set([
  "it", "that", "this", "what", "who", "where", "when", "why", "how",
  "he", "she", "let", "there", "here", "everyone", "everybody",
  "someone", "somebody", "anyone", "anybody", "nobody"
]);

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

function normalizeSegment(text: string): string {
  return text
    .replace(INVISIBLE, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/[ıİ]/g, "i")
    .replace(/ø/g, "o")
    .replace(/đ/g, "d")
    .replace(/ł/g, "l")
    .replace(/þ/g, "th")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(QUOTES, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .normalize("NFC");
}

/** Lowercase, fold accents and special letters, drop invisible characters and apostrophes/quotes.
 *  Fractions such as ½ stay fractions, so they never match a series number. */
export function normalizeShopSearch(text: string): string {
  const value = String(text ?? "");
  if (!HAS_FRACTION.test(value)) return normalizeSegment(value);
  return value.split(FRACTIONS)
    .map((part, i) => (i % 2 === 1 ? part : normalizeSegment(part)))
    .filter(Boolean)
    .join(" ");
}

/** Find q without splitting a letter from its combining mark (for example Hindi vowel signs). */
function findWhole(text: string, q: string, from = 0, wordStart = false): number {
  let i = text.indexOf(q, from);
  while (i >= 0) {
    const end = i + q.length;
    const next = end < text.length ? String.fromCodePoint(text.codePointAt(end)!) : "";
    const startsOnMark = /^\p{M}/u.test(q) && i > 0 && text[i - 1] !== " ";
    const startsWord = !wordStart || i === 0 || text[i - 1] === " ";
    if (startsWord && !startsOnMark && !/^\p{M}/u.test(next)) return i;
    i = text.indexOf(q, i + 1);
  }
  return -1;
}

function seriesNumber(book: ShopSearchBook): string {
  return book.series && book.series_number ? String(book.series_number) : "";
}

function contains(book: ShopSearchBook, q: string, posBase: string, wordStart = false): boolean {
  if (findWhole(posBase, q, 0, wordStart) >= 0) return true;
  const num = seriesNumber(book);
  if (!num) return false;
  const full = posBase ? posBase + " " + num : num;
  const startNum = full.length - num.length;

  // "Nancy Drew 02" means series number 2. Only the series number itself is matched this way.
  let candidate = q;
  const lastSpace = q.lastIndexOf(" ");
  const last = q.slice(lastSpace + 1);
  if (/^0+[0-9]+$/.test(last)) {
    const canonical = last.replace(/^0+/, "") || "0";
    if (canonical === num) candidate = q.slice(0, lastSpace + 1) + num;
  }
  for (const term of candidate === q ? [q] : [q, candidate]) {
    let from = 0;
    while (from <= full.length) {
      const i = findWhole(full, term, from, wordStart);
      if (i < 0) break;
      const end = i + term.length;
      if ((term === q && end <= startNum) || (i <= startNum && end === full.length)) return true;
      from = i + 1;
    }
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
 *  A possessive such as "Twain's" also matches the name itself ("Twain"), at the start of a word. */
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

  const queryText = raw.replace(INVISIBLE, "");
  const roots: string[] = [];
  let eligible = true;
  const stripped = queryText.replace(POSSESSIVE, (suffix: string, offset: number) => {
    const before = /[\p{L}\p{N}\p{M}'\u2018\u2019\u201a\u201b\u2032\u02bc\u0060\u00b4\u02b9\u02bb\u02bd\u2035]*$/u.exec(queryText.slice(0, offset))?.[0] ?? "";
    const root = normalizeShopSearch(before);
    if (CONTRACTIONS.has(root)) return suffix;
    if ((root.match(/\p{L}/gu) ?? []).length < 3) {
      eligible = false;
      return suffix;
    }
    roots.push(root);
    return "";
  });
  if (!eligible || roots.length === 0) return false;
  const fallback = normalizeShopSearch(stripped);
  if (!fallback || fallback === q) return false;
  const strict = new Set(roots.flatMap((root) => root.split(" ").slice(-1)));
  return fallback.split(" ").filter(Boolean).every((w) => contains(book, w, base, strict.has(w)));
}
