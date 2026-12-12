import { sql } from "./db";
import { clip } from "./form-text";
import { requestFromApp } from "./nine-plus-server";
import { gutenbergEpubPath } from "./gutenberg-classics";
import { lookupGutenbergGenre } from "./gutenberg-genre";
import { IMPORT_CAP_MESSAGE, MAX_NEW_IMPORTS_PER_DAY, claimImportSlot, importsToday } from "./import-cap";
import {
  catalogKey,
  freshCatalogHits,
  lookupGutenbergBook,
  relevantCatalogHits,
  searchGutendex,
  type CatalogHit
} from "./gutendex";

/** A teacher picks a Project Gutenberg hit in the Book list as "gb:<id>" (the forms build that value; they
 *  must not import this server file); the book is imported when
 *  the assignment is saved. Only a plain positive whole number is an id (same rule as addCatalogBook). */
const CHOICE = /^gb:([1-9][0-9]{0,6})$/;

export function gutenbergChoiceId(value: string): number {
  const match = CHOICE.exec(String(value ?? "").trim());
  return match ? Number(match[1]) : 0;
}

/** Project Gutenberg search for the teacher pages: the same steps as the parent shop (search, keep the
 *  relevant hits, drop what the viewer already has). `known` is the books this teacher can already see,
 *  so another family's private import is not hidden from the results. */
export async function searchNewGutenbergBooks(
  rawQuery: string,
  known: { slug: string; title: string; author: string }[]
): Promise<{ hits: CatalogHit[]; error: string }> {
  const q = clip(String(rawQuery ?? "").trim(), 100);
  if (!q) return { hits: [], error: "" };
  // P321: no full-catalog search in the iPhone app.
  if (await requestFromApp()) return { hits: [], error: "" };
  const result = await searchGutendex({ q, allowAdult: true });
  return {
    hits: freshCatalogHits(relevantCatalogHits(result.hits, q), known),
    error: result.error ?? ""
  };
}

export type ImportResult =
  | { ok: true; bookId: string; title: string }
  | { ok: false; message: string };

/** Put a Project Gutenberg book in LitLoot (or find the row that is already there) and return its id.
 *  This is the book-creation step of addCatalogBook, in the same order with the same messages: an
 *  existing gutenberg-{id} row is kept as is; otherwise Gutenberg is asked for the title and author
 *  (never taken from the form), a curated or already stored copy of the same work is reused, and only
 *  then is a new row inserted (ON CONFLICT (slug) DO NOTHING, so two requests share one row).
 *  It does not add the book to any kid's shelf. */
export async function importGutenbergBook(gutenbergId: number, accountKey: string): Promise<ImportResult> {
  if (!Number.isInteger(gutenbergId) || gutenbergId < 1 || gutenbergId > 9999999) {
    return { ok: false, message: "That book is not available in LitLoot." };
  }
  const db = sql();
  const slug = `gutenberg-${gutenbergId}`;
  const path = gutenbergEpubPath(gutenbergId);
  const existing = await db`SELECT id, title FROM books WHERE slug = ${slug} LIMIT 1`;
  let bookId = (existing[0] as { id: string } | undefined)?.id;
  let title = String((existing[0] as { title?: string } | undefined)?.title ?? "");
  if (!bookId) {
    // P226: a new book counts against the account's daily limit (see import-cap.ts); a book LitLoot has does not.
    if ((await importsToday(accountKey)) >= MAX_NEW_IMPORTS_PER_DAY) return { ok: false, message: IMPORT_CAP_MESSAGE };
    const found = await lookupGutenbergBook(gutenbergId);
    if (found === "not_found") return { ok: false, message: "That book is not available in LitLoot." };
    if (!found) {
      return {
        ok: false,
        message: "Could not check that book with Project Gutenberg right now. Try again in a few minutes."
      };
    }
    title = found.title;
    const catalog = (await db`SELECT id, title, author FROM books`) as { id: string; title: string; author: string }[];
    const same = catalog.find((book) => catalogKey(book.title, book.author) === catalogKey(found.title, found.author));
    if (same) {
      bookId = same.id;
      title = same.title;
    } else {
      // P215: the genre comes from Project Gutenberg's own subjects (fixed LitLoot list), blank when unknown.
      const genre = await lookupGutenbergGenre(gutenbergId);
      const slot = await claimImportSlot(accountKey);
      if (slot.over) return { ok: false, message: IMPORT_CAP_MESSAGE };
      let inserted;
      try {
        inserted = await db`
          INSERT INTO books (title, author, slug, price_cents, epub_path, genre)
          VALUES (${found.title}, ${found.author}, ${slug}, 0, ${path}, ${genre})
          ON CONFLICT (slug) DO NOTHING
          RETURNING id, title
        `;
      } catch (e) {
        await slot.release();
        throw e;
      }
      bookId = (inserted[0] as { id: string } | undefined)?.id;
      if (!bookId) {
        await slot.release(); // not a new book after all
        const again = await db`SELECT id, title FROM books WHERE slug = ${slug} LIMIT 1`;
        bookId = (again[0] as { id: string } | undefined)?.id;
        title = String((again[0] as { title?: string } | undefined)?.title ?? title);
      }
    }
  }
  if (!bookId) return { ok: false, message: "Could not add that book." };
  return { ok: true, bookId, title };
}
