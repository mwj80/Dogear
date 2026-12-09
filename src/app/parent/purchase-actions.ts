"use server";

import { auth } from "@clerk/nextjs/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import { gutenbergEpubPath } from "@/lib/gutenberg-classics";
import { catalogKey, lookupGutenbergBook } from "@/lib/gutendex";
import { lookupGutenbergGenre } from "@/lib/gutenberg-genre";
import { IMPORT_CAP_MESSAGE, MAX_NEW_IMPORTS_PER_DAY, claimImportSlot, householdImportKey, importsToday } from "@/lib/import-cap";
import { assertKidAccess } from "@/lib/kid-auth";
import { isUuid } from "@/lib/ids";
import { errorQuery } from "@/lib/form-error";

// P191: a frozen household cannot buy books (free books can still be added). Nothing is written.
const BOOK_BUY_FROZEN_MESSAGE =
  "Your account is paused while a payment issue is reviewed, so books can't be bought right now.";
const BOOK_BUY_FROZEN_KID_MESSAGE = "Books can't be bought right now. Ask your parent.";

function shopPath(childId: string, by: "parent" | "self") {
  return by === "self" ? `/kid/${childId}/shop` : "/parent/shop";
}

function fail(path: string, message: string): never {
  redirect(`${path}?${errorQuery(message)}`);
}

function isRedirect(err: unknown) {
  return (
    typeof err === "object" &&
    err !== null &&
    "digest" in err &&
    String((err as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")
  );
}

type Buyer = {
  householdId: string;
  canSelfPurchase: boolean;
  canBrowseAdult: boolean;
};

/** Resolve who is buying. Self uses the kid session; parent uses Clerk. */
async function resolveBuyer(childId: string, by: "parent" | "self", back: string): Promise<Buyer> {
  const db = sql();
  if (by === "self") {
    await assertKidAccess(childId);
    const rows = await db`
      SELECT household_id::text AS household_id,
             COALESCE(can_self_purchase, false) AS can_self_purchase,
             COALESCE(can_browse_adult, false) AS can_browse_adult
      FROM children
      WHERE id = ${childId}::uuid
      LIMIT 1
    `;
    const kid = rows[0] as
      | { household_id: string | null; can_self_purchase: boolean; can_browse_adult: boolean }
      | undefined;
    if (!kid) fail(back, "Kid not found.");
    if (!kid.can_self_purchase) fail(back, "This kid is not authorized to buy books.");
    if (!kid.household_id) fail(back, "Not enough balance.");
    return {
      householdId: kid.household_id,
      canSelfPurchase: true,
      canBrowseAdult: kid.can_browse_adult
    };
  }

  const { userId } = await auth();
  if (!userId) fail(back, "Please sign in again.");
  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const rows = await db`
    SELECT COALESCE(can_self_purchase, false) AS can_self_purchase,
           COALESCE(can_browse_adult, false) AS can_browse_adult
    FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const kid = rows[0] as { can_self_purchase: boolean; can_browse_adult: boolean } | undefined;
  if (!kid) fail(back, "Kid not found.");
  return {
    householdId: household.household_id,
    canSelfPurchase: kid.can_self_purchase,
    canBrowseAdult: kid.can_browse_adult
  };
}

export async function addOrBuyBook(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  const by = String(formData.get("by") ?? "parent") === "self" ? "self" : "parent";
  const returnTo = String(formData.get("return_to") ?? "");
  const allowedReturn =
    by === "parent" && (returnTo === "/parent" || returnTo === `/parent/kid/${childId}`)
      ? returnTo
      : null;
  const back = allowedReturn ?? shopPath(childId, by);
  const bookId = String(formData.get("book_id") ?? "");

  if (!isUuid(childId) || !isUuid(bookId)) fail(back, "Kid and book are required.");

  try {
    await ensureSchema();
    const buyer = await resolveBuyer(childId, by, back);
    const db = sql();

    const bookRows = await db`
      SELECT id, title, price_cents, slug FROM books WHERE id = ${bookId}::uuid LIMIT 1
    `;
    const book = bookRows[0] as { id: string; title: string; price_cents: number; slug: string | null } | undefined;
    if (!book) fail(back, "Book not found.");
    // Same rule as addCatalogBook: a kid without the full catalog cannot add an imported Gutenberg book.
    if (by === "self" && !buyer.canBrowseAdult && String(book.slug ?? "").startsWith("gutenberg-")) {
      fail(back, "This kid is not allowed to search the full catalog.");
    }

    const price = Number(book.price_cents || 0);
    const note = `Purchase: ${book.title}`;

    if (price > 0) {
      // Lock the pot, add the shelf row, then debit — all in one statement so a
      // second click cannot take money without the book, or take it twice.
      const result = await db`
        WITH lock_house AS (
          SELECT id, pot_available_cents, frozen_at
          FROM households
          WHERE id = ${buyer.householdId}::uuid
          FOR UPDATE
        ),
        ins AS (
          INSERT INTO kid_books (child_id, book_id, purchased_by)
          SELECT ${childId}::uuid, ${bookId}::uuid, ${by}
          WHERE EXISTS (
            SELECT 1 FROM lock_house WHERE pot_available_cents >= ${price} AND frozen_at IS NULL
          )
          ON CONFLICT DO NOTHING
          RETURNING child_id
        ),
        debit AS (
          UPDATE households h
          SET pot_available_cents = h.pot_available_cents - ${price}
          FROM ins
          WHERE h.id = ${buyer.householdId}::uuid
          RETURNING h.id
        ),
        led AS (
          INSERT INTO ledger (household_id, kind, amount_cents, note)
          SELECT ${buyer.householdId}::uuid, 'spend', ${price}, ${note}
          FROM debit
          RETURNING id
        )
        SELECT
          EXISTS (SELECT 1 FROM ins) AS added,
          EXISTS (
            SELECT 1 FROM kid_books
            WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
          ) AS owned,
          COALESCE((SELECT pot_available_cents >= ${price} FROM lock_house), false) AS can_afford,
          COALESCE((SELECT frozen_at IS NOT NULL FROM lock_house), false) AS frozen
      `;
      const row = result[0] as { added: boolean; owned: boolean; can_afford: boolean; frozen: boolean } | undefined;
      if (!row?.added) {
        // A double-tap (or a same-instant race) can land here after the first
        // statement already put the book on the shelf. Re-check now; if it is
        // there, treat it as success — no debit happened on this statement.
        const onShelf = await db`
          SELECT 1 FROM kid_books
          WHERE child_id = ${childId}::uuid AND book_id = ${bookId}::uuid
          LIMIT 1
        `;
        if (!onShelf[0] && row?.frozen) fail(back, by === "self" ? BOOK_BUY_FROZEN_KID_MESSAGE : BOOK_BUY_FROZEN_MESSAGE);
        if (!onShelf[0]) fail(back, `Not enough balance (need $${(price / 100).toFixed(2)}).`);
      }
    } else {
      const inserted = await db`
        INSERT INTO kid_books (child_id, book_id, purchased_by)
        VALUES (${childId}::uuid, ${bookId}::uuid, ${by})
        ON CONFLICT DO NOTHING
        RETURNING child_id
      `;
      // Already on the shelf (double-tap): fall through, no error banner.
    }

    revalidatePath("/parent");
    revalidatePath("/parent/shop");
    revalidatePath("/kid");
    revalidatePath(`/kid/${childId}/shop`);
    revalidatePath(`/parent/kid/${childId}`);
    const sep = back.includes("?") ? "&" : "?";
    // P197: the shop looks the title and kid name up from these ids; no text travels in the URL.
    let success = `${back}${sep}added=${bookId}`;
    if (by === "parent") success += `&kid=${childId}`;
    redirect(success);
  } catch (err) {
    if (isRedirect(err)) throw err;
    const message = err instanceof Error ? err.message : "Could not add that book.";
    fail(back, message);
  }
}

export async function addCatalogBook(formData: FormData) {
  const childId = String(formData.get("child_id") ?? "");
  const by = String(formData.get("by") ?? "parent") === "self" ? "self" : "parent";
  const back = shopPath(childId, by);

  if (!isUuid(childId)) fail(back, "Kid and book are required.");

  // Only a plain positive whole number is a Gutenberg id. Title and author are NOT taken from
  // the form (it can be edited); they come from the stored row or from Project Gutenberg below.
  const rawId = String(formData.get("gutenberg_id") ?? "").trim();
  const gutenbergId = /^[1-9][0-9]{0,6}$/.test(rawId) ? Number(rawId) : 0;
  if (!gutenbergId) fail(back, "Kid and book are required.");

  try {
    await ensureSchema();
    const buyer = await resolveBuyer(childId, by, back);
    if (by === "self" && !buyer.canBrowseAdult) {
      fail(back, "This kid is not allowed to search the full catalog.");
    }
    const db = sql();

    const slug = `gutenberg-${gutenbergId}`;
    const path = gutenbergEpubPath(gutenbergId);
    // A book already in LitLoot keeps its stored title; nothing is overwritten.
    const existing = await db`SELECT id, title FROM books WHERE slug = ${slug} LIMIT 1`;
    let bookId = (existing[0] as { id: string } | undefined)?.id;
    let title = String((existing[0] as { title?: string } | undefined)?.title ?? "");
    if (!bookId) {
      // P226: a new book counts against the family's daily limit (checked here before any call to Gutenberg, and again
      // atomically at the insert below). A book LitLoot already has never gets here.
      const importKey = householdImportKey(buyer.householdId);
      if ((await importsToday(importKey)) >= MAX_NEW_IMPORTS_PER_DAY) fail(back, IMPORT_CAP_MESSAGE);
      const found = await lookupGutenbergBook(gutenbergId);
      if (found === "not_found") fail(back, "That book is not available in LitLoot.");
      if (!found) fail(back, "Could not check that book with Project Gutenberg right now. Try again in a few minutes.");
      title = found.title;
      // A curated classic of the same work (for example alice for Gutenberg 11) stays the
      // row in LitLoot; do not add a second gutenberg-{id} copy.
      const catalog = (await db`SELECT id, title, author FROM books`) as { id: string; title: string; author: string }[];
      const same = catalog.find((book) => catalogKey(book.title, book.author) === catalogKey(found.title, found.author));
      if (same) {
        bookId = same.id;
        title = same.title;
      } else {
        // P214/P215: the genre is never taken from the form (it is shown to every family). It comes from
        // Project Gutenberg's own subjects for this book, mapped to LitLoot's fixed genre list; no answer
        // within a short wait leaves it blank and the book is still added.
        const shownGenre = await lookupGutenbergGenre(gutenbergId);
        const slot = await claimImportSlot(importKey);
        if (slot.over) fail(back, IMPORT_CAP_MESSAGE);
        let inserted;
        try {
          inserted = await db`
            INSERT INTO books (title, author, slug, price_cents, epub_path, genre)
            VALUES (${found.title}, ${found.author}, ${slug}, 0, ${path}, ${shownGenre})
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
          // Another request added it a moment ago; use that row and its title.
          const again = await db`SELECT id, title FROM books WHERE slug = ${slug} LIMIT 1`;
          bookId = (again[0] as { id: string } | undefined)?.id;
          title = String((again[0] as { title?: string } | undefined)?.title ?? title);
        }
      }
    }
    if (!bookId) fail(back, "Could not add that book.");

    // P233: this adds a book for free, so it must be a free book. A Gutenberg id whose title and author match a
    // priced LitLoot copy (Pride and Prejudice, Treasure Island at 50 cents) used to put that priced copy on the
    // shelf with no charge. The shop never shows that button for such a book; a hand-made form post did it.
    const terms = await db`
      SELECT price_cents, COALESCE(drm_required, false) AS drm, COALESCE(license_status, 'available') AS license
      FROM books WHERE id = ${bookId}::uuid LIMIT 1
    `;
    const t = terms[0] as { price_cents: number; drm: boolean; license: string } | undefined;
    if (!t || t.drm || t.license !== "available") fail(back, "That book is not available in LitLoot.");
    if (Number(t.price_cents || 0) > 0) fail(back, "That book is in the LitLoot shop. Get it from the shop list.");

    await db`
      INSERT INTO kid_books (child_id, book_id, purchased_by)
      VALUES (${childId}::uuid, ${bookId}::uuid, ${by})
      ON CONFLICT DO NOTHING
    `;

    revalidatePath("/parent");
    revalidatePath("/parent/shop");
    revalidatePath("/kid");
    revalidatePath(`/kid/${childId}/shop`);
    const sep = back.includes("?") ? "&" : "?";
    // P197: the shop looks the title and kid name up from these ids; no text travels in the URL.
    let success = `${back}${sep}added=${bookId}`;
    if (by === "parent") success += `&kid=${childId}`;
    redirect(success);
  } catch (err) {
    if (isRedirect(err)) throw err;
    const message = err instanceof Error ? err.message : "Could not add that book.";
    fail(back, message);
  }
}

export async function toggleFullCatalog(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const childId = String(formData.get("child_id") ?? "");
  const can = formData.get("can_browse_adult") === "on";
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid is required");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const kidNameRows = await db`
    SELECT display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const kidName = String((kidNameRows[0] as { display_name: string } | undefined)?.display_name ?? "kid");

  await db`
    UPDATE children
    SET can_browse_adult = ${can}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
  `;

  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
  revalidatePath(`/kid/${childId}/shop`);
  redirect(`/parent/kid/new?catalog=${can ? "on" : "off"}&kid=${childId}`);
}

export async function toggleSelfPurchase(formData: FormData) {
  const { userId } = await auth();
  if (!userId) throw new Error("Not signed in");

  const childId = String(formData.get("child_id") ?? "");
  const can = formData.get("can_self_purchase") === "on";
  if (!isUuid(childId)) fail("/parent/kid/new", "Kid is required");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const kidNameRows = await db`
    SELECT display_name FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const kidName = String((kidNameRows[0] as { display_name: string } | undefined)?.display_name ?? "kid");

  await db`
    UPDATE children
    SET can_self_purchase = ${can}
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
  `;

  revalidatePath("/parent");
  revalidatePath("/parent/kid/new");
  redirect(`/parent/kid/new?permission=${can ? "allowed" : "removed"}&kid=${childId}`);
}
