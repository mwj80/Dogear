/**
 * P215: the genre of a newly imported Project Gutenberg book comes from Gutenberg's own data for that
 * book (its subjects and bookshelves, read from Gutendex on the server), never from form text.
 * Subjects are mapped to a small fixed list of LitLoot genre labels below; nothing else can be stored.
 * Nothing mapped, a slow or failed lookup, or an unknown book leaves the genre empty (the book is still added).
 */
export const LITLOOT_GENRES = [
  "Horror",
  "Mystery",
  "Fantasy",
  "Science Fiction",
  "Adventure",
  "Romance",
  "Historical Fiction",
  "Children's",
  "Classic"
] as const;
export type LitLootGenre = (typeof LITLOOT_GENRES)[number];

/** Words that point at a genre, in the order they win when a book has several. */
const SUBJECT_RULES: [LitLootGenre, RegExp][] = [
  ["Horror", /\b(horror|gothic fiction|ghost stor|vampire|supernatural)/],
  ["Mystery", /\b(detective|mystery|mysteries|crime)/],
  ["Fantasy", /\b(fantasy|fairy tale|fairy stor|fables?)\b/],
  ["Science Fiction", /\bscience fiction\b/],
  ["Adventure", /\badventure/],
  ["Romance", /\b(love stories|romance)/],
  ["Historical Fiction", /\bhistorical fiction\b/],
  ["Children's", /\b(children's|juvenile)/]
];
const SHELF_RULES: [LitLootGenre, RegExp][] = [
  ["Horror", /\bhorror\b|\bgothic fiction\b/],
  ["Mystery", /\bmystery\b|\bdetective\b|\bcrime\b/],
  ["Adventure", /category: adventure/],
  ["Romance", /category: romance/],
  ["Historical Fiction", /\bhistorical fiction\b/],
  ["Children's", /children's literature|children & young adult/],
  ["Classic", /classics of literature/]
];

function firstMatch(rules: [LitLootGenre, RegExp][], texts: string[]): LitLootGenre | null {
  for (const [genre, re] of rules) if (texts.some((t) => re.test(t))) return genre;
  return null;
}

/** Map Gutenberg subjects and bookshelves to one allowed LitLoot genre, or null. Subjects are tried first. */
export function mapGutenbergGenre(subjects: unknown, bookshelves: unknown): LitLootGenre | null {
  const clean = (v: unknown) =>
    (Array.isArray(v) ? v : [])
      .filter((x): x is string => typeof x === "string")
      .slice(0, 60)
      // "Category: Science-Fiction & Fantasy" says nothing about which of the two it is.
      .map((x) => x.slice(0, 200).toLowerCase().replace(/science-fiction & fantasy/g, ""));
  const subj = clean(subjects);
  const shelves = clean(bookshelves);
  return firstMatch(SUBJECT_RULES, subj) ?? firstMatch(SHELF_RULES, shelves) ?? firstMatch(SUBJECT_RULES, shelves);
}

const GENRE_LOOKUP_TIMEOUT_MS = 2500;

/** The mapped genre for one Gutenberg book id, or null. Never throws; waits at most GENRE_LOOKUP_TIMEOUT_MS. */
export async function lookupGutenbergGenre(gutenbergId: number): Promise<LitLootGenre | null> {
  if (!Number.isInteger(gutenbergId) || gutenbergId < 1 || gutenbergId > 9999999) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GENRE_LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(`https://gutendex.com/books/?ids=${gutenbergId}`, {
      signal: controller.signal,
      cache: "no-store",
      headers: { "User-Agent": "LitLoot/1.0 (https://app.litloot.us)", Accept: "application/json" }
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { results?: { id?: number; subjects?: unknown; bookshelves?: unknown }[] };
    const book = (data.results ?? []).find((b) => b?.id === gutenbergId);
    return book ? mapGutenbergGenre(book.subjects, book.bookshelves) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
