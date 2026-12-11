import { gutenbergCoverUrl } from "./gutenberg-classics";
import { allowOutbound } from "./outbound-limit";

export type CatalogHit = {
  gutenbergId: number;
  title: string;
  author: string;
  subjects: string[];
  epubUrl: string;
  coverUrl: string;
  teaser: string;
};

export type CatalogResult = {
  hits: CatalogHit[];
  error?: string;
};

const AMP = String.fromCharCode(38);

function safeChar(code: number): string | null {
  if (!Number.isFinite(code) || code < 1 || code > 0x10ffff) return null;
  if (code >= 0xd800 && code <= 0xdfff) return null;
  return String.fromCodePoint(code);
}

/** Decode the XML character references in OPDS text: the five named ones and numeric ones. */
function decodeXml(text: string): string {
  return text
    .replace(new RegExp(AMP + "#(\\d+);", "g"), (m, digits) => safeChar(Number(digits)) ?? m)
    .replace(new RegExp(AMP + "#[xX]([0-9a-fA-F]+);", "g"), (m, hex) => safeChar(parseInt(hex, 16)) ?? m)
    .split(AMP + "lt;").join("<")
    .split(AMP + "gt;").join(">")
    .split(AMP + "quot;").join('"')
    .split(AMP + "apos;").join("'")
    .split(AMP + "amp;").join(AMP);
}

function tagText(entry: string, tag: string) {
  const match = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? decodeXml(match[1].replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim() : "";
}

/** OPDS search entries put the author in <content>, but some put "3411 downloads" there instead. */
function opdsAuthor(content: string): string {
  const text = content.trim();
  return !text || /^[\d,.\s]+downloads?$/i.test(text) ? "Unknown" : text;
}

/** OPDS marks books that are not in English with the language in brackets after the title. */
const NON_ENGLISH_TITLE =
  /\((French|Finnish|German|Spanish|Italian|Dutch|Portuguese|Latin|Tagalog|Swedish|Danish|Norwegian|Hungarian|Esperanto|Chinese|Japanese|Greek|Russian|Polish|Catalan|Czech|Welsh|Icelandic|Galician|Irish|Afrikaans|Hebrew|Arabic|Romanian|Serbian|Ukrainian|Bulgarian|Slovenian|Slovak|Croatian|Estonian|Latvian|Lithuanian|Korean|Bengali|Yiddish|Occitan|Frisian|Breton|Gaelic|Scots|Maori|Sanskrit|Old English|Middle English|Interlingua|Cebuano|Iloko|Bodo|Friulian|Turkish|Persian|Hindi|Basque|Faroese|Romani|Nahuatl|Inuktitut|Cherokee|Navajo)\)/i;

export type BookLookup = { title: string; author: string } | "not_found" | null;

/** One key for one book, so two editions or a curated row and a Gutenberg card of the same
 *  work can be recognized as the same. Lowercase, accents folded, apostrophes dropped,
 *  other punctuation turned into spaces, a leading "the" / "a" / "an" dropped from the title,
 *  bracketed edition notes dropped, and a trailing "; or, ..." subtitle dropped (so
 *  "Moby Dick; Or, The Whale" matches "Moby Dick"). Author words are sorted so
 *  "Carroll, Lewis" matches "Lewis Carroll". */
export function catalogKey(title: string, author: string): string {
  const tidy = (value: string) =>
    value
      .replace(/\s*\[[^\]]*\]\s*/g, " ")
      .replace(/\s*[;,]\s+or,\s+.*$/i, "")
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[\u2018\u2019\u201a\u201b\u2032`']/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/^(the|a|an) /, "");
  const titleKey = tidy(title);
  const authorKey = tidy(author).split(" ").filter(Boolean).sort().join(" ");
  return titleKey + "\t" + authorKey;
}

/** Drop Gutenberg search hits already in LitLoot (by id, or by title and author) and
 *  later hits that are another edition of an earlier hit. The first new title+author is kept. */
export function freshCatalogHits(
  hits: CatalogHit[],
  known: { slug: string; title: string; author: string }[]
): CatalogHit[] {
  const knownIds = new Set(
    known.filter((book) => book.slug.startsWith("gutenberg-")).map((book) => book.slug)
  );
  const seen = new Set(known.map((book) => catalogKey(book.title, book.author)));
  const fresh: CatalogHit[] = [];
  for (const hit of hits) {
    if (knownIds.has("gutenberg-" + hit.gutenbergId)) continue;
    const key = catalogKey(hit.title, hit.author);
    if (seen.has(key)) continue;
    seen.add(key);
    fresh.push(hit);
  }
  return fresh;
}

/** Words that do not have to appear in a result for it to match the search. */
const QUERY_STOP_WORDS = new Set(["a", "an", "the", "of", "and", "or", "in", "on", "to", "for", "by", "at", "with"]);

/** The words of a text, folded. Apostrophes split words like other punctuation ("o'henry" is
 *  "o" and "henry", the same rule as upstreamSearchText); with joinApostrophes they are dropped
 *  instead ("don't" is "dont"). */
function searchWords(text: string, joinApostrophes = false): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u2018\u2019\u201a\u201b\u2032`']/g, joinApostrophes ? "" : " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

/** A typed possessive ("alice's") means the name: the 's is removed. */
function withoutPossessive(text: string): string {
  return text.replace(/['\u2018\u2019\u201b\u2032`][sS](?![\p{L}\p{N}])/gu, "");
}

/** The words the shop's own book search must find, each in the title or the author. Any
 *  punctuation splits words, like upstreamSearchText ("moby-dick" is "moby" and "dick"), so a
 *  hyphen or dot in the search matches the space in the title. */
export function localSearchTerms(query: string): string[] {
  return withoutPossessive(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** Project Gutenberg search is loose and returns books that only share a subject or a
 *  translator with the words typed. Keep a hit only when every word of the search appears in
 *  its title or author: a word of 4 or more letters may be the start of a word ("carro" finds
 *  Carroll), a word of 1 to 3 letters and a number must be a whole word ("oz" finds
 *  "Wizard of Oz" but not "Ozaki"). Words like "the" and "of" are ignored unless the search
 *  is only such words. A search that is a book's Gutenberg id keeps that book. When no hit
 *  matches (a topic such as "mystery", or a misspelling), the hits are returned unchanged.
 *  When some kept hits have a word in the title or in an author surname, hits that only match
 *  a first or middle name are dropped: "alice" keeps Alice in Wonderland and drops a costume
 *  history by Alice Morse Earle. A surname search ("carroll", "baum") is unchanged. If every
 *  kept hit is a first-name match only, they are all kept. */
export function relevantCatalogHits(hits: CatalogHit[], query: string): CatalogHit[] {
  const all = searchWords(withoutPossessive(query));
  if (all.length === 0) return hits;
  const significant = all.filter((word) => !QUERY_STOP_WORDS.has(word));
  const wanted = significant.length > 0 ? significant : all;
  const kept = hits.filter((hit) => {
    const text = hit.title + " " + hit.author;
    const words = searchWords(text).concat(searchWords(text, true));
    return wanted.every((word) => wordIn(word, words, hit.gutenbergId));
  });
  if (kept.length === 0) return hits;
  // Prefer title and surname matches over a first-name-only author match, when both exist.
  const strong = kept.filter((hit) => {
    const titleWords = searchWords(hit.title).concat(searchWords(hit.title, true));
    const surnames = authorSurnames(hit.author);
    return wanted.some((word) => wordIn(word, titleWords, hit.gutenbergId) || wordIn(word, surnames, hit.gutenbergId));
  });
  return strong.length > 0 ? strong : kept;
}

function wordIn(word: string, words: string[], gutenbergId: number): boolean {
  if (/^[0-9]+$/.test(word) && word === String(gutenbergId)) return true;
  if (word.length >= 4 && !/^[0-9]+$/.test(word)) return words.some((have) => have.startsWith(word));
  return words.includes(word);
}

/** The family name of each person in an author string. "L. Frank Baum" and "Baum, L. Frank"
 *  both yield "baum"; "Lewis Carroll and Alice Gerstenberg" yields "carroll" and "gerstenberg".
 *  A comma with only one name (plus a leading "von" or "de") before it is "Last, First"; a
 *  comma with more words before it is treated as a list of people. */
function authorSurnames(author: string): string[] {
  const particles = new Set(["von", "van", "de", "da", "di", "del", "della", "der", "den", "ten", "ter", "le", "la", "du", "des", "bin", "al", "st", "saint"]);
  const names: string[] = [];
  const lastOf = (phrase: string) => {
    for (const join of [false, true]) {
      const words = searchWords(phrase, join);
      if (words.length > 0) names.push(words[words.length - 1]);
    }
  };
  for (const chunk of author.split(/\s*(?:;|\/|&|\band\b)\s*/i)) {
    if (!chunk.trim()) continue;
    if (!chunk.includes(",")) {
      lastOf(chunk);
      continue;
    }
    const before = chunk.slice(0, chunk.indexOf(","));
    const beforeWords = searchWords(before);
    const significant = beforeWords.filter((word) => !particles.has(word)).length;
    if (beforeWords.length > 0 && significant <= 1) lastOf(before);
    else for (const piece of chunk.split(",")) lastOf(piece);
  }
  return names;
}

/**
 * Read one book's title and author from Project Gutenberg by id (its OPDS page, 8 s).
 * Returns "not_found" for an unknown id or a book that is not English text, and null when
 * Gutenberg did not answer properly (down, slow, or a maintenance page).
 */
export async function lookupGutenbergBook(id: number): Promise<BookLookup> {
  if (!Number.isInteger(id) || id < 1 || id > 9999999) return "not_found";
  // P147: a limit on how often one account or address can make us call Project Gutenberg. Over the limit
  // answers like "Gutenberg did not answer", which the callers already show as "try again in a few minutes".
  if (!(await allowOutbound("lookup"))) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(`https://www.gutenberg.org/ebooks/${id}.opds`, {
      signal: controller.signal,
      cache: "no-store",
      headers: {
        "User-Agent": "LitLoot/1.0 (https://app.litloot.us)",
        Accept: "application/atom+xml, application/xml, text/xml, */*"
      }
    });
    if (res.status === 404) return "not_found";
    if (!res.ok) {
      console.error("OPDS lookup failed", id, res.status);
      return null;
    }
    const xml = await res.text();
    const entry = xml.match(/<entry>[\s\S]*?<\/entry>/)?.[0] ?? "";
    const title = tagText(entry, "title");
    if (!entry || !title) return null;
    if (!/<p>\s*Language:\s*English\s*<\/p>/i.test(entry) || !/<p>\s*Category:\s*Text\s*<\/p>/i.test(entry)) {
      return "not_found";
    }
    // The feed title is "{title} by {author}".
    const feedTitle = tagText(xml, "title");
    const prefix = `${title} by `;
    const author = feedTitle.startsWith(prefix) ? feedTitle.slice(prefix.length).trim() : "";
    return { title: title.slice(0, 200), author: (author || "Unknown").slice(0, 120) };
  } catch (err) {
    console.error("OPDS lookup error", id, err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type GutendexBook = {
  id: number;
  title: string;
  authors?: { name: string }[];
  subjects?: string[];
  languages?: string[];
  copyright?: boolean | null;
};

/** The text sent to Gutendex and OPDS: every run of characters that is not a letter or a digit
 *  (apostrophes, hyphens, dots, quotes, ampersands, semicolons, angle brackets and so on)
 *  becomes one space, so "moby-dick", "dr. jekyll" and "o'henry" are sent as "moby dick",
 *  "dr jekyll" and "o henry".
 *  Accented letters are kept. A search with no letter or digit at all gives "" (no upstream call).
 *  Project Gutenberg's OPDS search already treats punctuation as a space, but it answers a
 *  search such as "'; DROP TABLE x" or "x' or '1'='1" with a 504 after 5 s. */
function upstreamSearchText(text: string): string {
  return text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** P232: Gutendex sometimes answers with a Cloudflare challenge (403) or hangs. Gutendex gets 2.5 s, and after a
 *  failure this server instance skips it for 10 minutes.
 *  P339: every new server instance paid that 403 wait again on its first search, because the skip lived in memory.
 *  Project Gutenberg's own OPDS search is now asked first and Gutendex is only the fallback when OPDS is down, so a
 *  Gutendex outage costs nothing while OPDS works. The OPDS retry (after a 502/503/504) only happens while there is
 *  time left in one 8 s budget, so a search never waits more than about 8 s for OPDS. Good results are kept for 5
 *  minutes per instance, so the same search again (paging back, a second kid) is instant and sends nothing out. */
const GUTENDEX_TIMEOUT_MS = 2500;
const GUTENDEX_SKIP_MS = 10 * 60 * 1000;
let gutendexSkipUntil = 0;
const OPDS_BUDGET_MS = 8000;
const OPDS_MIN_RETRY_MS = 2500;
const SEARCH_CACHE_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX = 200;
const searchCache = new Map<string, { at: number; result: CatalogResult }>();
const CATALOG_DOWN = "The online book catalog is not answering right now. Books already in LitLoot still show here. Try again in a few minutes.";

/** P339: test hook. Clears the per-instance search cache and the Gutendex skip. */
export function resetCatalogSearchState() {
  searchCache.clear();
  gutendexSkipUntil = 0;
}

async function gutendexApiSearch(q: string): Promise<CatalogResult | null> {
  if (Date.now() < gutendexSkipUntil) return null;
  const skipGutendex = (why: string) => {
    gutendexSkipUntil = Date.now() + GUTENDEX_SKIP_MS;
    console.error("Gutendex search failed", why, "- skipping Gutendex for 10 minutes");
  };
  try {
    // Simple ?search= only — copyright/languages filters timed out past 20s.
    const res = await fetch(
      `https://gutendex.com/books/?search=${encodeURIComponent(q)}`,
      {
        signal: AbortSignal.timeout(GUTENDEX_TIMEOUT_MS),
        cache: "no-store",
        headers: {
          "User-Agent": "LitLoot/1.0 (https://app.litloot.us)",
          Accept: "application/json"
        }
      }
    );
    if (res.ok) {
      const data = (await res.json()) as { results?: GutendexBook[] };
      const hits: CatalogHit[] = [];
      for (const book of data.results ?? []) {
        if (book.copyright === true) continue;
        if (book.languages?.length && !book.languages.includes("en")) continue;
        const title = (book.title || "").trim();
        if (!title) continue;
        const gutenbergId = book.id;
        hits.push({
          gutenbergId,
          title,
          author: book.authors?.[0]?.name || "Unknown",
          subjects: book.subjects ?? [],
          epubUrl: `https://www.gutenberg.org/cache/epub/${gutenbergId}/pg${gutenbergId}.epub`,
          coverUrl: gutenbergCoverUrl(gutenbergId),
          teaser: "A public-domain book from Project Gutenberg."
        });
        if (hits.length >= 20) break;
      }
      return { hits };
    }
    const body = await res.text().catch(() => "");
    skipGutendex(`${res.status}${/just a moment|cf-chl|challenge/i.test(body) ? " (Cloudflare challenge)" : ""}`);
  } catch (err) {
    skipGutendex(err instanceof Error ? err.message : String(err));
  }
  return null;
}

/** Project Gutenberg's own OPDS search. null = outage (not "no results"). */
async function opdsSearch(q: string): Promise<CatalogResult | null> {
  const started = Date.now();
  const left = () => OPDS_BUDGET_MS - (Date.now() - started);
  try {
    const params = new URLSearchParams({ query: q });
    const opdsFetch = (ms: number) =>
      fetch(`https://www.gutenberg.org/ebooks/search.opds/?${params}`, {
        signal: AbortSignal.timeout(ms),
        cache: "no-store",
        headers: {
          "User-Agent": "LitLoot/1.0 (https://app.litloot.us)",
          Accept: "application/atom+xml, application/xml, text/xml, */*"
        }
      });
    let res = await opdsFetch(OPDS_BUDGET_MS);
    if (res.status === 502 || res.status === 503 || res.status === 504) {
      await res.text().catch(() => "");
      // About 1 search in 30 gets a 504 and works on the next try: try once more, only while time is left.
      if (left() < OPDS_MIN_RETRY_MS) {
        console.error("OPDS search failed", res.status, "no time left to retry");
        return null;
      }
      console.error("OPDS search retry", res.status);
      res = await opdsFetch(left());
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("OPDS search failed", res.status, body.slice(0, 120));
      return null;
    }
    const xml = await res.text();
    // A 200 that is not an Atom feed (a maintenance page, an empty body) is an outage, not "no results".
    // A real search with no matches still comes back as a feed, just without book entries.
    if (!/<feed[\s>]/i.test(xml)) {
      console.error("OPDS search failed", res.status, "not a feed", xml.slice(0, 120));
      return null;
    }
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];

    const hits: CatalogHit[] = [];
    for (const entry of entries) {
      const idUrl = tagText(entry, "id");
      const idMatch = idUrl.match(/\/ebooks\/(\d+)\.opds/);
      if (!idMatch) continue;
      const title = tagText(entry, "title");
      if (!title || NON_ENGLISH_TITLE.test(title)) {
        continue;
      }
      const gutenbergId = Number(idMatch[1]);
      hits.push({
        gutenbergId,
        title,
        author: opdsAuthor(tagText(entry, "content")),
        subjects: [],
        epubUrl: `https://www.gutenberg.org/cache/epub/${gutenbergId}/pg${gutenbergId}.epub`,
        coverUrl: gutenbergCoverUrl(gutenbergId),
        teaser: "A public-domain book from Project Gutenberg."
      });
      if (hits.length >= 20) break;
    }
    return { hits };
  } catch (err) {
    console.error("OPDS search error", err instanceof Error ? err.message : err);
    return null;
  }
}

/** Search the public-domain catalog. P339: Project Gutenberg's OPDS search first; Gutendex fallback; 5 min cache. */
export async function searchGutendex(opts: {
  q: string;
  allowAdult: boolean;
}): Promise<CatalogResult> {
  const q = upstreamSearchText(opts.q);
  if (!q) return { hits: [] };
  const key = q.toLowerCase();
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_MS) return cached.result;
  // P147: a limit on how many catalog searches one account or address can make us send each hour.
  if (!(await allowOutbound("search"))) {
    return { hits: [], error: "Too many catalog searches just now. Wait a little while and try again." };
  }
  const result = (await opdsSearch(q)) ?? (await gutendexApiSearch(q));
  if (!result) return { hits: [], error: CATALOG_DOWN };
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest !== undefined) searchCache.delete(oldest);
  }
  searchCache.set(key, { at: Date.now(), result });
  return result;
}
