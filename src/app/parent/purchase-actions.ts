"use server";

import { auth } from "@clerk/nextjs/server";
import { isNinePlusSafe, kidIsUnder13 } from "@/lib/nine-plus";
import { requestFromApp } from "@/lib/nine-plus-server";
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
import { KID_DAILY_CAP_MESSAGE, KID_PAID_BOOKS_PER_DAY, acquireFamilyBook, familyBookStatus, kidPaidBooksToday, type AcquireResult } from "@/lib/family-books";
import { SHOP_BOOK_PRICE_CENTS, centsText } from "@/lib/book-pricing";

// P191: a frozen household cannot buy books. P237: that includes the family's free books. Nothing is written.
const BOOK_BUY_FROZEN_MESSAGE =
  "Your account is paused while a payment issue is reviewed, so books can't be bought right now.";
const BOOK_BUY_FROZEN_KID_MESSAGE = "Books can't be bought right now. Ask your parent.";

function shopPath(childId: string, by: "parent" | "self") {
  return by === "self" ? `/kid/${childId}/shop` : "/parent/shop";
}

function fail(path: string, message: string): never {
  redirect(`${path}?${errorQuery(message)}`);
}

/** P237: what to tell the buyer when nothing was added (money or a pause). Added or already owned: nothing. */
function refusal(r: AcquireResult, by: "parent" | "self"): string | null {
  if (r.outcome === "frozen") return by === "self" ? BOOK_BUY_FROZEN_KID_MESSAGE : BOOK_BUY_FROZEN_MESSAGE;
  if (r.outcome === "short") {
    return by === "self"
      ? `Not enough balance (books are ${centsText(SHOP_BOOK_PRICE_CENTS)}). Ask your parent.`
      : `Books are ${centsText(SHOP_BOOK_PRICE_CENTS)}. Your balance is $${(r.balanceCents / 100).toFixed(2)}. Add money to buy more books.`;
  }
  if (r.outcome === "missing") return "Could not add that book.";
  // P255: only a kid buying for themself can reach the daily cap.
  if (r.outcome === "kid_daily_cap") return KID_DAILY_CAP_MESSAGE;
  return null;
}

function isRedirect(err: unknown) {
  return (
    typeof err === "object" &&
    err !== null &&
    "digest" in err &&
    String((err as { digest?: unknown }).digest).startsWith("NEXT_REDIRECT")
  );
}

/** P245: an unexpected error (database, network, a bug) is logged for us and the buyer sees one fixed message; its
 * text (which can carry SQL or internal details) never reaches the page. Every planned refusal above is a redirect. */
const SHOP_FAILURE_MESSAGE = "Could not add that book. Try again in a minute.";
function shopFailure(back: string, err: unknown, where: string): never {
  console.error(`shop ${where} failed`, err instanceof Error ? err.message : err);
  fail(back, SHOP_FAILURE_MESSAGE);
}

type Buyer = {
  householdId: string;
  canSelfPurchase: boolean;
  canBrowseAdult: boolean;
  /** P321: true in the iPhone app, and for a kid under 13: only curated classics (except blocked ones), no full-catalog add. */
  filtered: boolean;
};

/** Resolve who is buying. Self uses the kid session; parent uses Clerk. */
async function resolveBuyer(childId: string, by: "parent" | "self", back: string): Promise<Buyer> {
  const db = sql();
  if (by === "self") {
    await assertKidAccess(childId);
    const rows = await db`
      SELECT household_id::text AS household_id,
             COALESCE(can_self_purchase, false) AS can_self_purchase,
             COALESCE(can_browse_adult, false) AS can_browse_adult,
             age
      FROM children
      WHERE id = ${childId}::uuid
      LIMIT 1
    `;
    const kid = rows[0] as
      | { household_id: string | null; can_self_purchase: boolean; can_browse_adult: boolean; age: number | null }
      | undefined;
    if (!kid) fail(back, "Kid not found.");
    if (!kid.can_self_purchase) fail(back, "This kid is not authorized to buy books.");
    if (!kid.household_id) fail(back, "Not enough balance.");
    return {
      householdId: kid.household_id,
      canSelfPurchase: true,
      canBrowseAdult: kid.can_browse_adult,
      filtered: (await requestFromApp()) || kidIsUnder13(kid.age)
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
    canBrowseAdult: kid.can_browse_adult,
    filtered: await requestFromApp()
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
      SELECT id, title, slug, COALESCE(genre, '') AS genre,
             COALESCE(drm_required, false) AS drm,
             COALESCE(license_status, 'available') AS license
      FROM books WHERE id = ${bookId}::uuid LIMIT 1
    `;
    const book = bookRows[0] as
      | { id: string; title: string; slug: string | null; genre: string; drm: boolean; license: string }
      | undefined;
    if (!book) fail(back, "Book not found.");
    // P247: same rule as addCatalogBook (P233) and class copies (P238): a DRM or unavailable book is never added.
    if (book.drm || book.license !== "available") fail(back, "That book is not available in LitLoot.");
    // P321/P324: in the iPhone app, and for a kid under 13, only curated classics that are not blocked can be added
    // (the shop lists only those; imported full-catalog books are refused).
    if (buyer.filtered && !isNinePlusSafe({ slug: book.slug, genre: book.genre })) {
      fail(back, "That book is not available here.");
    }
    // Same rule as addCatalogBook: a kid without the full catalog cannot add an imported Gutenberg book.
    if (by === "self" && !buyer.canBrowseAdult && String(book.slug ?? "").startsWith("gutenberg-")) {
      fail(back, "This kid is not allowed to search the full catalog.");
    }

    // P237: every shop book is the family's: one of its free books while any are left, then 49 cents from the
    // family balance, in one locked statement (see acquireFamilyBook). Every kid in the family gets it.
    const result = await acquireFamilyBook({
      householdId: buyer.householdId,
      bookId,
      childId,
      by,
      title: book.title
    });
    const refused = refusal(result, by);
    if (refused) fail(back, refused);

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
    shopFailure(back, err, "addOrBuyBook");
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
    // P321: no full-catalog add in the iPhone app or for a kid under 13, before anything is looked up or imported.
    if (buyer.filtered) fail(back, "That book is not available here.");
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
      // P237: a family that could not take the book anyway (no free books left and not enough money, or paused)
      // is told so before anything is imported.
      const status = await familyBookStatus(buyer.householdId);
      if (!status.canAdd) {
        const why = refusal({ outcome: status.frozen ? "frozen" : "short", balanceCents: status.balanceCents, freeLeft: status.freeLeft }, by);
        fail(back, why ?? "Could not add that book.");
      }
      // P255: a kid at today's paid-book cap is told so before anything is imported (the purchase itself checks again).
      if (by === "self" && status.freeLeft === 0 && (await kidPaidBooksToday(buyer.householdId, childId)) >= KID_PAID_BOOKS_PER_DAY) {
        fail(back, KID_DAILY_CAP_MESSAGE);
      }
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

    // P233/P237: a DRM or unavailable book is never added this way. Any other book (a curated copy found by title
    // and author, or the imported one) goes into the family library like a shop purchase: free while the family
    // has free books left, otherwise 49 cents.
    const terms = await db`
      SELECT title, COALESCE(drm_required, false) AS drm, COALESCE(license_status, 'available') AS license
      FROM books WHERE id = ${bookId}::uuid LIMIT 1
    `;
    const t = terms[0] as { title: string; drm: boolean; license: string } | undefined;
    if (!t || t.drm || t.license !== "available") fail(back, "That book is not available in LitLoot.");
    const result = await acquireFamilyBook({
      householdId: buyer.householdId,
      bookId,
      childId,
      by,
      title: String(t.title || title)
    });
    const refused = refusal(result, by);
    if (refused) fail(back, refused);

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
    shopFailure(back, err, "addCatalogBook");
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
    SELECT display_name, age FROM children
    WHERE id = ${childId}::uuid AND household_id = ${household.household_id}::uuid
    LIMIT 1
  `;
  const kidRow = kidNameRows[0] as { display_name: string; age: number | null } | undefined;
  const kidName = String(kidRow?.display_name ?? "kid");
  // P326: full-catalog search is only for kids 13 and older (a blank age counts as under 13). Turning it OFF is always allowed;
  // turning it ON is refused here too, so a direct call cannot store the flag for a younger kid.
  if (can && kidRow && kidIsUnder13(kidRow.age)) {
    fail("/parent/kid/new", "Full-catalog search is only for kids 13 and older. Save an age of 13 or more first.");
  }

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
