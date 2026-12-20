import { sql } from "./db";
import { pruneClassBooks } from "./family-books";
import { CLASS_COPY_MIN_HOUSEHOLDS } from "./book-pricing";

/** P238: assignment books are free for the assigned students, whatever the shop price (Matt, Dec 9 2026). They are
 *  class copies: on that student's shelf only (not shared with the family), and they leave the shelf when no class
 *  assigns the book any more, unless the family owns it. DRM or unavailable titles are never given. Never debits. */

/** After a kid joins a class: grant the class's current assignment books to the kids enrolled in it, once the class
 *  has kids from CLASS_COPY_MIN_HOUSEHOLDS households. The kid who joined gets them; so does everyone already
 *  enrolled, which only adds anything when this join brought the class up to the threshold. */
export async function grantFreeAssignmentBooks(childId: string, classId: string) {
  const db = sql();
  await db`
    INSERT INTO kid_books (child_id, book_id, purchased_by, source)
    SELECT e.child_id, a.book_id, 'self', 'class'
    FROM enrollments e
    JOIN assignments a ON a.class_id = e.class_id
    JOIN books b ON b.id = a.book_id
    WHERE e.class_id = ${classId}::uuid
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
      AND (
        SELECT count(DISTINCT c.household_id)
        FROM enrollments ce JOIN children c ON c.id = ce.child_id
        WHERE ce.class_id = ${classId}::uuid AND c.household_id IS NOT NULL
      ) >= ${CLASS_COPY_MIN_HOUSEHOLDS}
    ON CONFLICT DO NOTHING
  `;
  void childId; // the joining kid is one of the enrolled kids above
}

/** Grant one book to every kid currently enrolled, if it is not DRM and is available, and (P550) the class has kids
 *  from CLASS_COPY_MIN_HOUSEHOLDS households. */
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
      AND (
        SELECT count(DISTINCT c.household_id)
        FROM enrollments ce JOIN children c ON c.id = ce.child_id
        WHERE ce.class_id = ${classId}::uuid AND c.household_id IS NOT NULL
      ) >= ${CLASS_COPY_MIN_HOUSEHOLDS}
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

/** P571: the classes these kids are enrolled in right now (read before the kids leave, are removed or are deleted). */
export async function classIdsOfKids(childIds: string[]): Promise<string[]> {
  if (!childIds.length) return [];
  const db = sql();
  try {
    const rows = (await db`SELECT DISTINCT class_id::text AS id FROM enrollments WHERE child_id = ANY(${childIds}::uuid[])`) as { id: string }[];
    return rows.map((r) => r.id);
  } catch (e) {
    // Best effort, like endClassBooks: a failed read only skips the tidy-up of the other students.
    console.error("class lookup before tidy-up failed", e);
    return [];
  }
}

/** P571: after kids leave, are removed or are deleted, also tidy the kids still in those classes: if a class dropped
 *  below CLASS_COPY_MIN_HOUSEHOLDS families, its free class copies leave the remaining students shelves right away. */
export async function endClassBooksForClasses(classIds: string[], alsoChildIds: string[] = []) {
  const ids = new Set(alsoChildIds);
  if (classIds.length) {
    const db = sql();
    const rows = (await db`SELECT DISTINCT child_id::text AS id FROM enrollments WHERE class_id = ANY(${classIds}::uuid[])`) as { id: string }[];
    for (const r of rows) ids.add(r.id);
  }
  await endClassBooks([...ids]);
}
