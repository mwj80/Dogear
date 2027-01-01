import { SubmitButton } from "@/app/submit-button";
export const metadata = { title: "Shop for books" };

import Link from "next/link";
import CoverTile from "@/app/cover-tile";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { assertKidAccess } from "@/lib/kid-auth";
import { ensureSchema } from "@/lib/ensure-schema";
import { ensureClassics } from "@/lib/ensure-classics";
import { BOOK_GENRES, coverAndTeaserForSlug } from "@/lib/gutenberg-classics";
import { searchGutendex, freshCatalogHits, relevantCatalogHits } from "@/lib/gutendex";
import { addOrBuyBook, addCatalogBook } from "@/app/parent/purchase-actions";
import { shownError } from "@/lib/form-error";
import { SHOP_BOOK_PRICE_CENTS, centsText, freeLeftText } from "@/lib/book-pricing";
import { familyBookStatus } from "@/lib/family-books";
import { FILTERED_SHOP_SLUGS, kidIsUnder13, kidShopNote, shopGenres } from "@/lib/nine-plus";
import { requestFromApp } from "@/lib/nine-plus-server";
import { moneyText } from "@/lib/book-pricing";
import { ShopFilter } from "./shop-filter";
import { cleanShopQuery, shopBookMatches } from "@/lib/shop-search";
import { BackLink } from "@/app/back-link";

// P594: display only. How many books a genre section shows before "Show all".
const SHOP_SECTION_PREVIEW = 4;

function money(cents: number) {
  // P449: a negative family balance was written $-12.50 here; show it as -$12.50, like the parent pages (P390/P445).
  // Zero and positive amounts are unchanged. Display only.
  return moneyText(cents);
}

export default async function KidShopPage({
  params,
  searchParams
}: {
  params: Promise<{ childId: string }>;
  searchParams: Promise<{ q?: string; genre?: string; error?: string; es?: string; added?: string }>;
}) {
  const { childId } = await params;
  await assertKidAccess(childId);
  if (!isUuid(childId)) notFound();
  const filters = await searchParams;
  // Cap the search at 100 characters. Matching ignores accents, apostrophe style and case,
  // and looks at the title, author and series name.
  const q = cleanShopQuery(filters.q); // P401: never cut an emoji in half
  let genre = String(filters.genre ?? "").trim();
  const error = shownError(filters.error, filters.es);
  const db = sql();
  await ensureSchema();
  await ensureClassics();
  // P197: the "added" banner is built from the book id (?added=<book id>), never from URL text. The book
  // must be on this kid's own shelf.
  let added: { title: string | null } | null = null;
  if (isUuid(String(filters.added ?? ""))) {
    added = { title: null };
    try {
      const rows = (await db`
        SELECT b.title FROM books b
        WHERE b.id = ${String(filters.added)}::uuid
          AND EXISTS (SELECT 1 FROM kid_books kb WHERE kb.book_id = b.id AND kb.child_id = ${childId}::uuid)
        LIMIT 1
      `) as { title: string }[];
      if (rows[0]) added = { title: String(rows[0].title ?? "").trim() || null };
    } catch {
      // lookup failed: the generic message below
    }
  }

  const kids = await db`
    SELECT id, display_name,
           COALESCE(can_self_purchase, false) AS can_self_purchase,
           COALESCE(can_browse_adult, false) AS can_browse_adult,
           household_id, age
    FROM children
    WHERE id = ${childId}::uuid
    LIMIT 1
  `;
  const kid = kids[0] as
    | {
        id: string;
        display_name: string;
        can_self_purchase: boolean;
        can_browse_adult: boolean;
        household_id: string;
        age: number | null;
      }
    | undefined;
  if (!kid) notFound();

  if (!kid.can_self_purchase) {
    return (
      <main>
        <header className="top">
          <BackLink href={`/kid/${kid.id}`} place="Kid Home" />
        </header>
        <h1>Shop for books</h1>
        <p>You don’t have permission to buy books. Ask a parent.</p>
      </main>
    );
  }

  // P237: every book is the family's: free while the family has free books left, then one price.
  const status = await familyBookStatus(kid.household_id);
  const balance = status.balanceCents;
  const freeNow = status.freeLeft > 0;
  const priceText = centsText(SHOP_BOOK_PRICE_CENTS);
  // P321/P324: kids under 13 (no stored age counts as under 13) and anyone in the iPhone app get the curated classics
  // (except blocked ones) and no full-catalog search, whatever the parent's full-catalog switch says.
  const inApp = await requestFromApp();
  const filtered = inApp || kidIsUnder13(kid.age);
  // P520: a genre in the URL that this kid's genre list does not offer (an old or edited link) is ignored, so the
  // list and the "All genres" choice in the dropdown agree instead of showing no matches for a hidden filter.
  if (genre && !shopGenres(BOOK_GENRES, filtered).includes(genre)) genre = "";
  const allowAdult = filtered ? false : Boolean(kid.can_browse_adult);
  const shopNote = kidShopNote({ inApp, age: kid.age, canBrowseAdult: Boolean(kid.can_browse_adult) });

  const books = (await db`
    SELECT b.id, b.slug, b.title, b.author, COALESCE(b.genre, '') AS genre, b.price_cents,
           b.series, b.series_number, b.teaser, b.cover_url
    FROM books b
    WHERE NOT EXISTS (
      SELECT 1 FROM kid_books kb
      WHERE kb.child_id = ${kid.id}::uuid AND kb.book_id = b.id
    )
      -- P596: DRM-required and unavailable books are not listed. The purchase action still refuses them.
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
      AND (${genre} = '' OR b.genre = ${genre})
      AND (${filtered}::boolean = false OR b.slug = ANY(${[...FILTERED_SHOP_SLUGS]}::text[]))
      -- Full catalog off: only the curated kids classics, not books imported from Project Gutenberg.
      AND (${allowAdult} OR b.slug NOT LIKE 'gutenberg-%')
      -- Imported books are private to the family whose kids hold them (curated books are public).
      AND (b.slug NOT LIKE 'gutenberg-%'
           OR EXISTS (
             SELECT 1 FROM kid_books kb2 JOIN children c2 ON c2.id = kb2.child_id
             WHERE kb2.book_id = b.id AND c2.household_id = ${kid.household_id}::uuid))
    ORDER BY COALESCE(b.series, b.title), b.series_number NULLS LAST, b.title
  `) as { id: string; slug: string; title: string; author: string; genre: string; price_cents: number; series: string | null; series_number: number | null; teaser: string | null; cover_url: string | null }[];

  // P596: search in app code so accents, apostrophe style, case and series names match the live filter.
  // The query is still capped at 100 characters above. Visibility rules stay in the SQL.
  const listedBooks = q ? books.filter((book) => shopBookMatches(q, book)) : books;

  // Full catalog off: no Project Gutenberg search at all (adding one would be refused anyway).
  const catalogResult = q && allowAdult ? await searchGutendex({ q, allowAdult }) : { hits: [] };
  // Only books this family can see count as already in LitLoot (see the parent shop).
  const knownRows = (await db`
    SELECT slug, title, author FROM books b
    WHERE b.slug NOT LIKE 'gutenberg-%'
       OR EXISTS (
         SELECT 1 FROM kid_books kb2 JOIN children c2 ON c2.id = kb2.child_id
         WHERE kb2.book_id = b.id AND c2.household_id = ${kid.household_id}::uuid)
  `) as { slug: string; title: string; author: string }[];
  const freshCatalog = freshCatalogHits(relevantCatalogHits(catalogResult.hits, q), knownRows);

  const renderBook = (book: (typeof listedBooks)[number]) => {
          const canAfford = !status.frozen && (freeNow || balance >= SHOP_BOOK_PRICE_CENTS);
          const meta = { cover: book.cover_url || coverAndTeaserForSlug(book.slug).cover, teaser: book.teaser || coverAndTeaserForSlug(book.slug).teaser };
          const seriesLabel = book.series
            ? `${book.series}${book.series_number ? ` #${book.series_number}` : ""}`
            : null;
          return (
            <div key={book.id} className="card" data-shop-book="" data-shop-text={[book.title, book.author, book.series || ""].join(" ")} data-shop-fields={JSON.stringify({ title: book.title, author: book.author, series: book.series, series_number: book.series_number })} style={{ display: "flex", gap: "0.85rem", alignItems: "flex-start" }}>
              {meta.cover && (
<CoverTile src={meta.cover} title={book.title} />
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                {seriesLabel && (
                  <p className="muted" style={{ margin: "0 0 0.15rem", fontSize: "0.8rem", fontWeight: 600 }}>
                    {seriesLabel}
                  </p>
                )}
                <p style={{ margin: "0 0 0.2rem" }}>
                  <strong>{book.title}</strong> — {book.author}
                  {book.genre ? ` · ${book.genre}` : ""}
                </p>
                {meta.teaser && (
                  <p className="muted" style={{ margin: "0 0 0.35rem", fontSize: "0.9rem" }}>{meta.teaser}</p>
                )}
                <p className="muted" style={{ margin: "0 0 0.5rem" }}>{freeNow ? "Free" : priceText}</p>
                {canAfford ? (
                  <form action={addOrBuyBook}>
                    <input type="hidden" name="child_id" value={kid.id} />
                    <input type="hidden" name="book_id" value={book.id} />
                    <input type="hidden" name="by" value="self" />
                    <SubmitButton pendingLabel={freeNow ? "Adding…" : "Buying…"}>
                      {freeNow ? "Get it free" : `Buy for ${priceText}`}
                    </SubmitButton>
                  </form>
                ) : (
                  <p className="muted">{status.frozen ? "Books can't be bought right now. Ask your parent." : "Not enough balance."}</p>
                )}
              </div>
            </div>
          );
  };

  return (
    <main>
      <header className="top">
        <BackLink href={`/kid/${kid.id}`} place="Kid Home" />
      </header>
      <h1>Shop for books</h1>
      <p>Available balance: {money(balance)}{freeNow ? ` · your family has ${freeLeftText(status.freeLeft)}` : ""}</p>
      <p className="muted">Books cost {priceText} from your family&apos;s balance and are shared with your family.</p>

      {error && (
        <div className="warning" role="alert">{error}</div>
      )}
      {added && (
        <div className="warning" role="status" style={{ borderColor: "#2e7d32", color: "#2e7d32" }}>
          {added.title ? <>Added {added.title} to your family library.</> : <>Book added to your family library.</>}
        </div>
      )}

      <form key={`${q}|${genre}`} method="get" className="card" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
        <input
          type="search"
          name="q"
          defaultValue={q}
          maxLength={100}
          placeholder="Search title, author, or series"
          aria-label="Search title, author, or series"
          style={{ flex: "1 1 12rem" }}
        />
        <select name="genre" defaultValue={genre} aria-label="Genre">
          <option value="">All genres</option>
          {shopGenres(BOOK_GENRES, filtered).map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <button type="submit" className="btn secondary">Search</button>
        {(q || genre) && (
          <Link href={`/kid/${kid.id}/shop`}>Clear</Link>
        )}
      </form>

      {catalogResult.error && listedBooks.length === 0 && freshCatalog.length === 0 && (
        <div className="card">
          <p className="muted">{catalogResult.error}</p>
        </div>
      )}

      {listedBooks.length === 0 && freshCatalog.length === 0 && catalogResult.error ? null : listedBooks.length === 0 && freshCatalog.length === 0 ? (
        <div className="card">
          <p>{q || genre ? "No books match that search." : "No more books to add right now."}</p>
          <p className="muted">
            {q || genre
              ? "Try a different title, author, or genre."
              : filtered ? "Check back later for more books." : "Search by title or author to find more from Project Gutenberg."}
          </p>
          {(q || genre) && (
            <p><a href={`/kid/${childId}/shop`}>Clear search</a></p>
          )}
        </div>
      ) : (
        <>
        {/* P594: display only. Books grouped by genre, a few per section with "Show all", filtered
            client-side by the search box above. The cards, prices and purchase forms are unchanged. */}
        <ShopFilter>
        {shopSections(listedBooks).map((section) => (
        <section key={section.name} className="shop-section" data-shop-section="">
        <h2>{section.name}</h2>
        {section.books.slice(0, SHOP_SECTION_PREVIEW).map((book) => renderBook(book))}
        {section.books.length > SHOP_SECTION_PREVIEW && (
          <details className="shop-more">
            <summary>Show all {section.books.length} {section.name} books</summary>
            {section.books.slice(SHOP_SECTION_PREVIEW).map((book) => renderBook(book))}
          </details>
        )}
        </section>
        ))}
        </ShopFilter>
        </>
      )}

      {freshCatalog.length > 0 && (
        <>
          <h2>From Project Gutenberg</h2>
          {freshCatalog.map((hit) => (
            <div key={hit.gutenbergId} className="card" style={{ display: "flex", gap: "0.85rem", alignItems: "flex-start" }}>
<CoverTile src={hit.coverUrl} title={hit.title} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <p style={{ margin: "0 0 0.2rem" }}>
                  <strong>{hit.title}</strong> — {hit.author}
                </p>
                <p className="muted" style={{ margin: "0 0 0.35rem", fontSize: "0.9rem" }}>{hit.teaser}</p>
                <p className="muted" style={{ margin: "0 0 0.5rem" }}>{freeNow ? "Free" : priceText}</p>
                {/* P435 (Matt, Dec 13): same test and lines as the curated books above. The server already refuses. */}
                {!status.frozen && (freeNow || balance >= SHOP_BOOK_PRICE_CENTS) ? (
                <form action={addCatalogBook}>
                  <input type="hidden" name="child_id" value={kid.id} />
                  <input type="hidden" name="gutenberg_id" value={hit.gutenbergId} />
                  <input type="hidden" name="title" value={hit.title} />
                  <input type="hidden" name="author" value={hit.author} />
                  <input type="hidden" name="by" value="self" />
                  <SubmitButton pendingLabel={freeNow ? "Adding…" : "Buying…"}>{freeNow ? "Get it free" : `Buy for ${priceText}`}</SubmitButton>
                </form>
                ) : (
                  <p className="muted">{status.frozen ? "Books can't be bought right now. Ask your parent." : "Not enough balance."}</p>
                )}
              </div>
            </div>
          ))}
        </>
      )}
      {/* P594: the note about full catalog search now sits below the books, so the books come first. */}
      {shopNote && (
        <p className="muted shop-note" data-shop-note="">{shopNote}</p>
      )}
    </main>
  );
}

/** P594: display only. Group the listed books by genre (A to Z), keeping each genre's existing order; no genre goes last. */
function shopSections<T extends { genre: string }>(books: T[]): { name: string; books: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const b of books) {
    const name = (b.genre || "").trim() || "More books";
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(b);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === "More books" ? 1 : b === "More books" ? -1 : a.localeCompare(b)))
    .map(([name, list]) => ({ name, books: list }));
}
