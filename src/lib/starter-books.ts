import { sql } from "./db";
import { ensureClassics } from "./ensure-classics";

const STARTER_SLUGS = ["alice", "oz", "peter-pan"];

/** Give a new kid Alice, Oz, and Peter Pan. Additive only; ignores missing slugs. */
export async function giveStarterBooks(childId: string, purchasedBy: string) {
  await ensureClassics();
  const db = sql();
  const books = await db`
    SELECT id FROM books WHERE slug IN ('alice', 'oz', 'peter-pan')
  `;
  for (const book of books as { id: string }[]) {
    await db`
      INSERT INTO kid_books (child_id, book_id, purchased_by)
      VALUES (${childId}::uuid, ${book.id}::uuid, ${purchasedBy})
      ON CONFLICT DO NOTHING
    `;
    await db`
      INSERT INTO progress (child_id, book_id, max_location, total_locations)
      VALUES (${childId}::uuid, ${book.id}::uuid, 0, 0)
      ON CONFLICT (child_id, book_id) DO NOTHING
    `;
  }
}
