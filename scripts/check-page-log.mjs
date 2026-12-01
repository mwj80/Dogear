// Calls saveProgressCore twice with the same max and asserts page_log is unchanged.
// Usage: node scripts/check-page-log.mjs
import { neon } from "@neondatabase/serverless";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is not set");
  process.exit(1);
}
const db = neon(url);

const shelf = await db`
  SELECT child_id::text AS child_id, book_id::text AS book_id
  FROM kid_books
  LIMIT 1
`;
const row = shelf[0];
if (!row) {
  console.error("No kid_books row to test against");
  process.exit(1);
}

const { saveProgressCore } = await import("../src/lib/progress.ts");

const before = await db`
  SELECT COALESCE(SUM(pages), 0)::int AS pages
  FROM page_log
  WHERE child_id = ${row.child_id}::uuid AND book_id = ${row.book_id}::uuid
    AND day = CURRENT_DATE
`;
const start = Number(before[0]?.pages ?? 0);

const prior = await db`
  SELECT max_location, total_locations
  FROM progress
  WHERE child_id = ${row.child_id}::uuid AND book_id = ${row.book_id}::uuid
  LIMIT 1
`;
const max = Number(prior[0]?.max_location ?? 5);
const total = Number(prior[0]?.total_locations ?? 100);

await saveProgressCore({
  childId: row.child_id,
  bookId: row.book_id,
  maxLocation: max,
  totalLocations: total
});
await saveProgressCore({
  childId: row.child_id,
  bookId: row.book_id,
  maxLocation: max,
  totalLocations: total
});

const after = await db`
  SELECT COALESCE(SUM(pages), 0)::int AS pages
  FROM page_log
  WHERE child_id = ${row.child_id}::uuid AND book_id = ${row.book_id}::uuid
    AND day = CURRENT_DATE
`;
const end = Number(after[0]?.pages ?? 0);

if (end !== start) {
  console.error(`page_log changed: ${start} -> ${end}`);
  process.exit(1);
}
console.log(`ok: page_log stayed at ${end} after two identical saves`);
