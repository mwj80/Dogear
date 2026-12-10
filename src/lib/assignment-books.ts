import { sql } from "./db";
import { pruneClassBooks } from "./family-books";

/** P238: assignment books are free for the assigned students, whatever the shop price (Matt, Dec 9 2026). They are
 *  class copies: on that student's shelf only (not shared with the family), and they leave the shelf when no class
 *  assigns the book any more, unless the family owns it. DRM or unavailable titles are never given. Never debits. */

/** Grant this class's current assignment books to one newly enrolled kid. */
export async function grantFreeAssignmentBooks(childId: string, classId: string) {
  const db = sql();
  await db`
    INSERT INTO kid_books (child_id, book_id, purchased_by, source)
    SELECT ${childId}::uuid, a.book_id, 'self', 'class'
    FROM assignments a
    JOIN books b ON b.id = a.book_id
    WHERE a.class_id = ${classId}::uuid
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
    ON CONFLICT DO NOTHING
  `;
}

/** Grant one book to every kid currently enrolled, if it is not DRM and is available. */
export async function grantFreeBookToClass(classId: string, bookId: string) {
  const db = sql();
  await db`
    INSERT INTO kid_books (child_id, book_id, purchased_by, source)
    SELECT e.child_id, ${bookId}::uuid, 'self', 'class'
    FROM enrollments e
    JOIN books b ON b.id = ${bookId}::uuid
    WHERE e.class_id = ${classId}::uuid
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
    ON CONFLICT DO NOTHING
  `;
}

/** The kids enrolled in a class right now (read before a change that ends their class books). */
export async function classKidIds(classId: string): Promise<string[]> {
  const db = sql();
  const rows = (await db`SELECT child_id::text AS id FROM enrollments WHERE class_id = ${classId}::uuid`) as { id: string }[];
  return rows.map((r) => r.id);
}

/** After a class, enrollment or assignment change: class copies those kids no longer need leave their shelves. */
export async function endClassBooks(childIds: string[]) {
  try {
    await pruneClassBooks(childIds);
  } catch (e) {
    console.error("class book cleanup failed", e);
  }
}

