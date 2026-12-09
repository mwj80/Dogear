/**
 * P215: the genre of a newly imported Project Gutenberg book comes from Gutenberg's own data for that
 * book (its subjects and bookshelves, read on the server from the book's Project Gutenberg catalog record), never from form text.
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
  "Classic",
  "Poetry",
  "Humor",
  "Biography"
] as const;
export type LitLootGenre = (typeof LITLOOT_GENRES)[number];

/** Words that point at a genre, in the order they win when a book has several (P220: Biography and Poetry first,
 *  because a life story or a poem collection often also lists the topic it is about; Humor and Children's
 *  come after the story genres; Classic is never picked from a subject, only from the Classics shelf, last). */
const SUBJECT_RULES: [LitLootGenre, RegExp][] = [
  ["Biography", /\b(biography|biographies|autobiograph|memoirs?\b)/],
  ["Poetry", /\b(poetry|poems|sonnets?\b|ballads)\b/],
  ["Horror", /\b(horror|gothic fiction|ghost stor|vampire|supernatural)/],
  ["Mystery", /\b(detective|mystery|mysteries|crime)/],
  ["Fantasy", /\b(fantasy|fairy tale|fairy stor|fables?)\b/],
  ["Science Fiction", /\bscience fiction\b/],
  ["Adventure", /\badventure/],
  ["Romance", /\b(love stories|romance)/],
  ["Historical Fiction", /\bhistorical fiction\b/],
  ["Humor", /\b(humou?r|humorous|satire)/],
  ["Children's", /\b(children's|juvenile)/]
];
const SHELF_RULES: [LitLootGenre, RegExp][] = [
  ["Biography", /\b(biograph|autobiograph)/],
  ["Poetry", /\bpoetry\b/],
  ["Horror", /\bhorror\b|\bgothic fiction\b/],
  ["Mystery", /\bmystery\b|\bdetective\b|\bcrime\b/],
  ["Adventure", /category: adventure/],
  ["Romance", /category: romance/],
  ["Historical Fiction", /\bhistorical fiction\b/],
  ["Humor", /\bhumou?r\b/],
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
  // P225: a play collection can sit on the "Category: Poetry" shelf (Shakespeare's Complete Works does; its subject is
  // "English drama"). When the book shows drama, that shelf alone does not make it Poetry: the Poetry rule is skipped
  // for the shelves (both passes), so the other shelves decide (Shakespeare's Classics shelf gives Classic) or nothing
  // is set. A "poetry"/"poems" subject still makes a book Poetry.
  const drama = [...subj, ...shelves].some((t) => /\bdrama|\bplays\b/.test(t));
  const shelfRules = drama ? SHELF_RULES.filter(([genre]) => genre !== "Poetry") : SHELF_RULES;
  const shelfSubjectRules = drama ? SUBJECT_RULES.filter(([genre]) => genre !== "Poetry") : SUBJECT_RULES;
  return firstMatch(SUBJECT_RULES, subj) ?? firstMatch(shelfRules, shelves) ?? firstMatch(shelfSubjectRules, shelves);
}

const GENRE_LOOKUP_TIMEOUT_MS = 2500;
const MAX_CATALOG_BYTES = 400_000;

function xmlText(v: string): string {
  return v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&").trim();
}

/** Subjects and bookshelves from one book's Project Gutenberg catalog record (the pgNNN.rdf file), or null when
 *  the record is not for that book. */
export function parseGutenbergCatalog(xml: string, gutenbergId: number): { subjects: string[]; bookshelves: string[] } | null {
  if (!xml.includes(`rdf:about="ebooks/${gutenbergId}"`)) return null;
  const values = (tag: string) => {
    const out: string[] = [];
    const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, "g");
    for (let m = re.exec(xml); m && out.length < 60; m = re.exec(xml)) {
      const v = /<rdf:value>([^<]*)<\/rdf:value>/.exec(m[1]);
      if (v) out.push(xmlText(v[1]));
    }
    return out;
  };
  return { subjects: values("dcterms:subject"), bookshelves: values("pgterms:bookshelf") };
}

/** The mapped genre for one Gutenberg book id, or null. Reads Project Gutenberg's own catalog record for the book
 *  (www.gutenberg.org, the same site the book files come from). Never throws; waits at most GENRE_LOOKUP_TIMEOUT_MS. */
export async function lookupGutenbergGenre(gutenbergId: number): Promise<LitLootGenre | null> {
  if (!Number.isInteger(gutenbergId) || gutenbergId < 1 || gutenbergId > 9999999) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GENRE_LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(`https://www.gutenberg.org/cache/epub/${gutenbergId}/pg${gutenbergId}.rdf`, {
      signal: controller.signal,
      cache: "no-store",
      headers: { "User-Agent": "LitLoot/1.0 (https://app.litloot.us)", Accept: "application/rdf+xml" }
    });
    if (!res.ok) return null;
    const xml = await res.text();
    if (xml.length > MAX_CATALOG_BYTES) return null;
    const record = parseGutenbergCatalog(xml, gutenbergId);
    return record ? mapGutenbergGenre(record.subjects, record.bookshelves) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
