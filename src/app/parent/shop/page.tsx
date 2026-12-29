import Link from "next/link";
import { SubmitButton } from "@/app/submit-button";
import CoverTile from "@/app/cover-tile";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { ensureClassics } from "@/lib/ensure-classics";
import { BOOK_GENRES, coverAndTeaserForSlug } from "@/lib/gutenberg-classics";
import { searchGutendex, freshCatalogHits, relevantCatalogHits, localSearchTerms } from "@/lib/gutendex";
import { addOrBuyBook, addCatalogBook } from "../purchase-actions";
import { ParentHeader } from "../header";
import { shownError } from "@/lib/form-error";
import { isUuid } from "@/lib/ids";
import { SHOP_BOOK_PRICE_CENTS, centsText, freeLeftText, moneyText } from "@/lib/book-pricing";
import { familyBookStatus } from "@/lib/family-books";
import { clip, oneLine } from "@/lib/form-text";
import { APP_SHOP_NOTE, FILTERED_SHOP_SLUGS, shopGenres } from "@/lib/nine-plus";
import { requestFromApp } from "@/lib/nine-plus-server";

export const metadata = { title: "Shop for books" };

export default async function ParentShopPage({
  searchParams
}: {
  searchParams: Promise<{ q?: string; genre?: string; error?: string; es?: string; added?: string; kid?: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const params = await searchParams;
  // Cap the search at 100 characters, and make % and _ match themselves in the title/author
  // search instead of acting as wildcards.
  const q = clip(oneLine(params.q), 100); // P401: never cut an emoji in half
  const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const terms = localSearchTerms(q).join(" ");
  let genre = String(params.genre ?? "").trim();
  // P321/P324: in the iPhone app the shop lists the curated classics except blocked ones, has no full-catalog search,
  // and does not show books imported from the full catalog.
  const inApp = await requestFromApp();
  // P520: a genre in the URL that the genre list does not offer (an old or edited link) is ignored, so the
  // list and the "All genres" choice in the dropdown agree instead of showing no matches for a hidden filter.
  if (genre && !shopGenres(BOOK_GENRES, inApp).includes(genre)) genre = "";
  const error = shownError(params.error, params.es);

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();
  await ensureClassics();

  const kids = (await db`
    SELECT id, display_name
    FROM children
    WHERE household_id = ${household.household_id}::uuid
    ORDER BY created_at
  `) as { id: string; display_name: string }[];

  const books = (await db`
    SELECT id, slug, title, author, COALESCE(genre, '') AS genre,
           COALESCE(price_cents, 0) AS price_cents,
           series, series_number, teaser, cover_url, age_min, age_max, publisher, source, drm_required
    FROM books
    WHERE (${q} = '' OR title ILIKE ${like} OR author ILIKE ${like}
           OR (${terms}::text <> '' AND NOT EXISTS (
                 SELECT 1 FROM unnest(string_to_array(${terms}::text, ' ')) AS t(term)
                 WHERE title NOT ILIKE '%' || t.term || '%' AND author NOT ILIKE '%' || t.term || '%')))
      AND (${genre} = '' OR genre = ${genre})
      AND (${inApp}::boolean = false OR books.slug = ANY(${[...FILTERED_SHOP_SLUGS]}::text[]))
      -- Books imported from Project Gutenberg (slug gutenberg-N) are private to the family whose
      -- kids hold them; curated books (any other slug) stay visible to every family.
      AND (books.slug NOT LIKE 'gutenberg-%'
           OR EXISTS (
             SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
             WHERE kb.book_id = books.id AND c.household_id = ${household.household_id}::uuid))
    ORDER BY COALESCE(series, title), series_number NULLS LAST, title
  `) as { id: string; slug: string; title: string; author: string; genre: string; price_cents: number; series: string | null; series_number: number | null; teaser: string | null; cover_url: string | null; age_min: number | null; age_max: number | null; publisher: string | null; source: string | null; drm_required: boolean }[];

  // P197: the "added" banner is built from ids (?added=<book id>&kid=<kid id>), never from URL text.
  // The book must be on the shelf of a kid in this family, and the kid must belong to this family.
  let added: { title: string | null; kid: string | null } | null = null;
  if (isUuid(String(params.added ?? ""))) {
    added = { title: null, kid: null };
    try {
      const kidParam = isUuid(String(params.kid ?? "")) ? String(params.kid) : null;
      const rows = (await db`
        SELECT b.title,
               (SELECT c.display_name FROM children c JOIN kid_books kb ON kb.child_id = c.id AND kb.book_id = b.id
                WHERE c.id = ${kidParam}::uuid AND c.household_id = ${household.household_id}::uuid LIMIT 1) AS kid
        FROM books b
        WHERE b.id = ${String(params.added)}::uuid
          AND EXISTS (SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
                      WHERE kb.book_id = b.id AND c.household_id = ${household.household_id}::uuid)
        LIMIT 1
      `) as { title: string; kid: string | null }[];
      if (rows[0]) added = { title: String(rows[0].title ?? "").trim() || null, kid: String(rows[0].kid ?? "").trim() || null };
    } catch {
      // lookup failed: the generic message below
    }
  }

  const catalogResult = q && !inApp ? await searchGutendex({ q, allowAdult: true }) : { hits: [] };
  // Only books this family can see count as already in LitLoot; another family's import is not
  // hidden from the Project Gutenberg results, so adding it links this family to the shared row.
  const knownRows = (await db`
    SELECT slug, title, author FROM books
    WHERE books.slug NOT LIKE 'gutenberg-%'
       OR EXISTS (
         SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
         WHERE kb.book_id = books.id AND c.household_id = ${household.household_id}::uuid)
  `) as { slug: string; title: string; author: string }[];
  const freshCatalog = freshCatalogHits(relevantCatalogHits(catalogResult.hits, q), knownRows);

  // P237: books belong to the family (one purchase, every kid reads it).
  const owned = (await db`
    SELECT book_id::text AS book_id FROM family_books WHERE household_id = ${household.household_id}::uuid
  `) as { book_id: string }[];
  const ownedSet = new Set(owned.map((o) => o.book_id));
  const status = await familyBookStatus(household.household_id);
  const freeNow = status.freeLeft > 0;
  const priceText = centsText(SHOP_BOOK_PRICE_CENTS);
  const buyer = kids[0]?.id ?? "";

  return (
    <main>
      <ParentHeader back />
      <h1>Shop for books</h1>
      <p className="muted">
        Every book is {priceText} from your LitLoot balance and is shared by all your kids. Your family&apos;s
        first 2 books are free. Kids you allow can buy for the family themselves.
      </p>
      {inApp && <p className="muted">{APP_SHOP_NOTE}</p>}

      <p>
        <strong>{freeNow ? `You have ${freeLeftText(status.freeLeft)}.` : `Balance: ${moneyText(status.balanceCents)}`}</strong>
      </p>

      {error && (
        <div className="warning" role="alert">{error}</div>
      )}
      {added && (
        <div className="warning" role="status" style={{ borderColor: "#2e7d32", color: "#2e7d32" }}>
          {added.title
            ? <>Added {added.title} to your family library. All your kids can read it.</>
            : <>Book added to your family library.</>}
        </div>
      )}

      <form key={`${q}|${genre}`} method="get" className="card" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
        <input
          type="search"
          name="q"
          defaultValue={q}
          maxLength={100}
          placeholder="Search title or author"
          aria-label="Search title or author"
          style={{ flex: "1 1 12rem" }}
        />
        <select name="genre" defaultValue={genre} aria-label="Genre">
          <option value="">All genres</option>
          {shopGenres(BOOK_GENRES, inApp).map((g) => (
            <option key={g} value={g}>{g}</option>
          ))}
        </select>
        <button type="submit" className="btn secondary">Search</button>
        {(q || genre) && (
          <Link href="/parent/shop">Clear</Link>
        )}
      </form>


      {catalogResult.error && books.length === 0 && freshCatalog.length === 0 && (
        <div className="card">
          <p className="muted">{catalogResult.error}</p>
        </div>
      )}

      {kids.length === 0 ? (
        <div className="card">
          <p><Link href="/parent/kid/new">Add a kid first.</Link></p>
        </div>
      ) : (
        <>
          {books.length === 0 && freshCatalog.length === 0 && catalogResult.error ? null : books.length === 0 && freshCatalog.length === 0 ? (
            <div className="card">
              <p>{q || genre ? "No books match that search." : "No books yet."}</p>
              {/* P512 (Matt, Dec 14): same hint and Clear search link as the kid shop's no-match card. */}
              {(q || genre) && (
                <>
                  <p className="muted">Try a different title, author, or genre.</p>
                  <p><a href="/parent/shop">Clear search</a></p>
                </>
              )}
            </div>
          ) : (
            books.map((book) => {
              const meta = { cover: book.cover_url || coverAndTeaserForSlug(book.slug).cover, teaser: book.teaser || coverAndTeaserForSlug(book.slug).teaser };
              const seriesLabel = book.series
                ? `${book.series}${book.series_number ? ` #${book.series_number}` : ""}`
                : null;
              return (
                <div key={book.id} className="card" style={{ display: "flex", gap: "0.85rem", alignItems: "flex-start" }}>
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
                      <strong>{book.title}</strong>
                      {book.author ? ` — ${book.author}` : ""}
                      {book.genre ? ` · ${book.genre}` : ""}{book.age_min != null ? ` · ages ${book.age_min}${book.age_max ? `–${book.age_max}` : "+"}` : ""}{ownedSet.has(book.id) ? "" : ` · ${freeNow ? "Free" : priceText}`}
                    </p>
                    {meta.teaser && (
                      <p className="muted" style={{ margin: "0 0 0.5rem", fontSize: "0.9rem" }}>{meta.teaser}</p>
                    )}
                    {ownedSet.has(book.id) ? (
                      <p className="muted" style={{ margin: 0 }}>In your family library</p>
                    ) : (
                      <form action={addOrBuyBook} style={{ display: "inline" }}>
                        <input type="hidden" name="child_id" value={buyer} />
                        <input type="hidden" name="book_id" value={book.id} />
                        <input type="hidden" name="by" value="parent" />
                        <SubmitButton className="btn secondary" pendingLabel={freeNow ? "Adding…" : "Buying…"}>
                          {freeNow ? "Get free for the family" : `Buy for the family · ${priceText}`}
                        </SubmitButton>
                      </form>
                    )}
                  </div>
                </div>
              );
            })
          )}

          {freshCatalog.length > 0 && (
            <>
              <h2>From Project Gutenberg</h2>
              <p className="muted">These are not in the shop yet. Adding one puts it in your family library ({freeNow ? "free" : priceText}).</p>
              {freshCatalog.map((hit) => (
                <div key={hit.gutenbergId} className="card" style={{ display: "flex", gap: "0.85rem", alignItems: "flex-start" }}>
<CoverTile src={hit.coverUrl} title={hit.title} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ margin: "0 0 0.2rem" }}>
                      <strong>{hit.title}</strong>
                      {hit.author ? ` — ${hit.author}` : ""} · {freeNow ? "Free" : priceText}
                    </p>
                    <p className="muted" style={{ margin: "0 0 0.5rem", fontSize: "0.9rem" }}>{hit.teaser}</p>
                    <form action={addCatalogBook} style={{ display: "inline" }}>
                      <input type="hidden" name="child_id" value={buyer} />
                      <input type="hidden" name="gutenberg_id" value={hit.gutenbergId} />
                      <input type="hidden" name="title" value={hit.title} />
                      <input type="hidden" name="author" value={hit.author} />
                      <input type="hidden" name="by" value="parent" />
                      <SubmitButton className="btn secondary" pendingLabel={freeNow ? "Adding…" : "Buying…"}>
                        {freeNow ? "Get free for the family" : `Buy for the family · ${priceText}`}
                      </SubmitButton>
                    </form>
                  </div>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </main>
  );
}
