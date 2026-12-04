import { gutenbergCoverUrl } from "./gutenberg-classics";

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

function tagText(entry: string, tag: string) {
  const match = entry.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return match ? match[1].replace(/<[^>]+>/g, "").trim() : "";
}

type GutendexBook = {
  id: number;
  title: string;
  authors?: { name: string }[];
  subjects?: string[];
  languages?: string[];
  copyright?: boolean | null;
};

/** Search the public-domain catalog. Gutendex first (fast when cached); OPDS fallback. */
export async function searchGutendex(opts: {
  q: string;
  allowAdult: boolean;
}): Promise<CatalogResult> {
  const q = opts.q.trim();
  if (!q) return { hits: [] };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    // Simple ?search= only — copyright/languages filters timed out past 20s.
    const res = await fetch(
      `https://gutendex.com/books/?search=${encodeURIComponent(q)}`,
      {
        signal: controller.signal,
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
    console.error("Gutendex search failed", res.status, body.slice(0, 120));
  } catch (err) {
    console.error("Gutendex search error", err instanceof Error ? err.message : err);
  } finally {
    clearTimeout(timer);
  }

  // Fallback: Project Gutenberg OPDS (also under maintenance today).
  const opdsController = new AbortController();
  const opdsTimer = setTimeout(() => opdsController.abort(), 8000);
  try {
    const params = new URLSearchParams({ query: q });
    const res = await fetch(
      `https://www.gutenberg.org/ebooks/search.opds/?${params}`,
      {
        signal: opdsController.signal,
        cache: "no-store",
        headers: {
          "User-Agent": "LitLoot/1.0 (https://app.litloot.us)",
          Accept: "application/atom+xml, application/xml, text/xml, */*"
        }
      }
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.error("OPDS search failed", res.status, body.slice(0, 120));
      return { hits: [], error: "The online book catalog is not answering right now. Books already in LitLoot still show here. Try again in a few minutes." };
    }
    const xml = await res.text();
    const entries = xml.match(/<entry>[\s\S]*?<\/entry>/g) ?? [];

    const hits: CatalogHit[] = [];
    for (const entry of entries) {
      const idUrl = tagText(entry, "id");
      const idMatch = idUrl.match(/\/ebooks\/(\d+)\.opds/);
      if (!idMatch) continue;
      const title = tagText(entry, "title");
      if (!title || /\(French\)|\(Finnish\)|\(German\)|\(Spanish\)|\(Italian\)/i.test(title)) {
        continue;
      }
      const gutenbergId = Number(idMatch[1]);
      hits.push({
        gutenbergId,
        title,
        author: tagText(entry, "content"),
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
    return { hits: [], error: "The online book catalog is not answering right now. Books already in LitLoot still show here. Try again in a few minutes." };
  } finally {
    clearTimeout(opdsTimer);
  }
}
