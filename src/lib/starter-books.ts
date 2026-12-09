import { sql } from "./db";
import { ensureClassics } from "./ensure-classics";
import { STARTER_SLUGS } from "./book-pricing";
import { syncFamilyShelf } from "./family-books";

/** Give a new kid Alice, Oz, and Peter Pan. Additive only; ignores missing slugs.
 *  P236: for a kid in a family they become family books ('starter', not counted toward the free books), and the
 *  kid also gets every other book the family owns. A teen without a family gets them on their own shelf. */
export async function giveStarterBooks(childId: string, purchasedBy: string) {
  await ensureClassics();
  const db = sql();
  const slugs = [...STARTER_SLUGS];
  const books = (await db`
    SELECT id FROM books WHERE slug = ANY(${slugs}::text[])
  `) as { id: string }[];
  const kid = (await db`SELECT household_id::text AS household_id FROM children WHERE id = ${childId}::uuid`)[0] as
    | { household_id: string | null }
    | undefined;
  const householdId = kid?.household_id ?? null;
  for (const book of books) {
    if (householdId) {
      await db`
        INSERT INTO family_books (household_id, book_id, acquired_via, price_cents)
        VALUES (${householdId}::uuid, ${book.id}::uuid, 'starter', 0)
        ON CONFLICT (household_id, book_id) DO NOTHING
      `;
    } else {
      await db`
        INSERT INTO kid_books (child_id, book_id, purchased_by, source)
        VALUES (${childId}::uuid, ${book.id}::uuid, ${purchasedBy}, 'starter')
        ON CONFLICT DO NOTHING
      `;
    }
  }
  if (householdId) await syncFamilyShelf({ householdId });
  for (const book of books) {
    await db`
      INSERT INTO progress (child_id, book_id, max_location, total_locations)
      VALUES (${childId}::uuid, ${book.id}::uuid, 0, 0)
      ON CONFLICT (child_id, book_id) DO NOTHING
    `;
  }
}
