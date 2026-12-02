import { sql } from "./db";

/** Free, non-DRM, available titles only. Never debits a household. */
const free = `
  b.price_cents = 0
  AND COALESCE(b.drm_required, false) = false
  AND COALESCE(b.license_status, 'available') = 'available'
`;

/** Grant this class's current free assignment books to one newly enrolled kid. */
export async function grantFreeAssignmentBooks(childId: string, classId: string) {
  const db = sql();
  await db`
    INSERT INTO kid_books (child_id, book_id, purchased_by)
    SELECT ${childId}::uuid, a.book_id, 'self'
    FROM assignments a
    JOIN books b ON b.id = a.book_id
    WHERE a.class_id = ${classId}::uuid
      AND b.price_cents = 0
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
    ON CONFLICT DO NOTHING
  `;
}

/** Grant one book to every kid currently enrolled, if it is free and available. */
export async function grantFreeBookToClass(classId: string, bookId: string) {
  const db = sql();
  await db`
    INSERT INTO kid_books (child_id, book_id, purchased_by)
    SELECT e.child_id, ${bookId}::uuid, 'self'
    FROM enrollments e
    JOIN books b ON b.id = ${bookId}::uuid
    WHERE e.class_id = ${classId}::uuid
      AND b.price_cents = 0
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
    ON CONFLICT DO NOTHING
  `;
}
