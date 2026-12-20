import { sql } from "./db";
import { CLASS_COPY_MIN_HOUSEHOLDS, FREE_FAMILY_BOOKS, SHOP_BOOK_PRICE_CENTS } from "./book-pricing";

type Db = ReturnType<typeof sql>;

/** P234: tables for family book ownership. Called from ensureSchema; every statement is idempotent. */
export async function ensureFamilyBooksSchema(db: Db) {
  // Each step tolerates another server doing the same step at the same moment (first deploy, several cold starts).
  await db`
    DO $$
    BEGIN
      CREATE TABLE IF NOT EXISTS family_books (
        household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
        book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        acquired_via text NOT NULL CHECK (acquired_via IN ('purchase', 'free_intro', 'starter', 'legacy')),
        price_cents integer NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
        purchased_by text CHECK (purchased_by IN ('parent', 'self')),
        bought_by_child uuid REFERENCES children(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (household_id, book_id)
      );
    EXCEPTION WHEN duplicate_table OR duplicate_object OR unique_violation THEN NULL;
    END $$
  `;
  await db`
    DO $$
    BEGIN
      ALTER TABLE households ADD COLUMN IF NOT EXISTS free_books_used integer NOT NULL DEFAULT 0;
    EXCEPTION WHEN duplicate_column OR unique_violation THEN NULL;
    END $$
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'households_free_books_used_range') THEN
        ALTER TABLE households
          ADD CONSTRAINT households_free_books_used_range CHECK (free_books_used BETWEEN 0 AND 2);
      END IF;
    EXCEPTION WHEN duplicate_object OR duplicate_table OR unique_violation THEN NULL;
    END $$
  `;
  await db`
    DO $$
    BEGIN
      ALTER TABLE kid_books ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy';
    EXCEPTION WHEN duplicate_column OR unique_violation THEN NULL;
    END $$
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kid_books_source_check') THEN
        ALTER TABLE kid_books
          ADD CONSTRAINT kid_books_source_check CHECK (source IN ('legacy', 'family', 'class', 'starter'));
      END IF;
    EXCEPTION WHEN duplicate_object OR duplicate_table OR unique_violation THEN NULL;
    END $$
  `;
  await db`
    DO $$
    BEGIN
      CREATE INDEX IF NOT EXISTS kid_books_book_idx ON kid_books (book_id);
    EXCEPTION WHEN duplicate_table OR duplicate_object OR unique_violation THEN NULL;
    END $$
  `;
}

export type AcquireOutcome = "free" | "paid" | "owned" | "short" | "frozen" | "missing" | "kid_daily_cap";

/** P255 (Matt): paid books a kid may buy for themself (kid is the buyer) per New York day. Parents are not capped;
 *  the family's free books don't count. */
export const KID_PAID_BOOKS_PER_DAY = 5;
export const KID_DAILY_CAP_MESSAGE = `You bought ${KID_PAID_BOOKS_PER_DAY} books today. That's the most for one day, so you can buy more tomorrow! If you need a book today, ask your parent.`;

/** Paid books this kid bought for themself today (New York day). */
export async function kidPaidBooksToday(householdId: string, childId: string): Promise<number> {
  const rows = await sql()`
    SELECT count(*)::int AS n FROM family_books
    WHERE household_id = ${householdId}::uuid
      AND bought_by_child = ${childId}::uuid
      AND purchased_by = 'self'
      AND acquired_via = 'purchase'
      AND created_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
  `;
  return Number((rows[0] as { n: number } | undefined)?.n ?? 0);
}
export type AcquireResult = { outcome: AcquireOutcome; balanceCents: number; freeLeft: number };

/**
 * P234: add a book to a family's library: one of the family's free books while any are left, otherwise
 * SHOP_BOOK_PRICE_CENTS from the family pot. One statement: the family row is locked first, so two requests at
 * the same moment take turns (the second sees the counter and balance the first left). The (family, book) key means
 * a book is only ever taken or charged once. Every kid in the family gets it on their shelf. The ledger note stays
 * "Purchase: <title>" with no reward: check-unlocks (P193) relies on it to keep book money out of gift cards.
 * P255: when a kid is the buyer and the book would cost money, it is added only while that kid has bought fewer than
 * KID_PAID_BOOKS_PER_DAY paid books today. The kid's purchases take turns on a per-kid lock held for the whole
 * transaction, and the count is read by the insert statement itself after that lock, so simultaneous requests cannot
 * go past the cap. Parent purchases run exactly as before (no lock, no cap).
 */
export async function acquireFamilyBook(opts: {
  householdId: string;
  bookId: string;
  childId: string | null;
  by: "parent" | "self";
  title: string;
}): Promise<AcquireResult> {
  const db = sql();
  const price = SHOP_BOOK_PRICE_CENTS;
  const free = FREE_FAMILY_BOOKS;
  const note = `Purchase: ${opts.title}`;
  const kidBuyer = opts.by === "self" && !!opts.childId;
  const kidCap = KID_PAID_BOOKS_PER_DAY;
  const acquire = db`
    WITH h AS (
      SELECT id, pot_available_cents, frozen_at, free_books_used
      FROM households
      WHERE id = ${opts.householdId}::uuid
      FOR UPDATE
    ),
    fb AS (
      INSERT INTO family_books (household_id, book_id, acquired_via, price_cents, purchased_by, bought_by_child)
      SELECT h.id, ${opts.bookId}::uuid,
             CASE WHEN h.free_books_used < ${free} THEN 'free_intro' ELSE 'purchase' END,
             CASE WHEN h.free_books_used < ${free} THEN 0 ELSE ${price}::int END,
             ${opts.by}, ${opts.childId}::uuid
      FROM h
      WHERE h.frozen_at IS NULL
        AND (h.free_books_used < ${free} OR h.pot_available_cents >= ${price})
        AND (
          ${kidBuyer} = false
          OR h.free_books_used < ${free}
          OR (
            SELECT count(*) FROM family_books k
            WHERE k.household_id = h.id
              AND k.bought_by_child = ${opts.childId}::uuid
              AND k.purchased_by = 'self'
              AND k.acquired_via = 'purchase'
              AND k.created_at >= ((now() AT TIME ZONE 'America/New_York')::date)::timestamp AT TIME ZONE 'America/New_York'
          ) < ${kidCap}
        )
      ON CONFLICT (household_id, book_id) DO NOTHING
      RETURNING acquired_via, price_cents
    ),
    upd AS (
      UPDATE households
      SET free_books_used = households.free_books_used + CASE WHEN fb.acquired_via = 'free_intro' THEN 1 ELSE 0 END,
          pot_available_cents = households.pot_available_cents - fb.price_cents
      FROM fb
      WHERE households.id = ${opts.householdId}::uuid
      RETURNING households.pot_available_cents, households.free_books_used
    ),
    led AS (
      INSERT INTO ledger (household_id, kind, amount_cents, note)
      SELECT ${opts.householdId}::uuid, 'spend', fb.price_cents, ${note}
      FROM fb
      WHERE fb.price_cents > 0
      RETURNING id
    ),
    shelf AS (
      INSERT INTO kid_books (child_id, book_id, purchased_by, source)
      SELECT c.id, ${opts.bookId}::uuid,
             CASE WHEN c.id = ${opts.childId}::uuid THEN ${opts.by} ELSE 'parent' END, 'family'
      FROM children c, fb
      WHERE c.household_id = ${opts.householdId}::uuid
      ON CONFLICT (child_id, book_id) DO UPDATE SET source = 'family'
      RETURNING child_id
    )
    SELECT (SELECT acquired_via FROM fb) AS via,
           (SELECT pot_available_cents FROM upd) AS pot_after,
           (SELECT free_books_used FROM upd) AS free_after,
           (SELECT count(*) FROM shelf)::int AS shelved,
           (SELECT count(*) FROM led)::int AS ledgered
  `;
  let rows: unknown[];
  if (kidBuyer) {
    const [, got] = await db.transaction([
      db`SELECT pg_advisory_xact_lock(hashtext(${`kidbuy:${opts.childId}`}))`,
      acquire
    ]);
    rows = got as unknown[];
  } else {
    rows = await acquire;
  }
  const r = rows[0] as { via: string | null; pot_after: number | null; free_after: number | null } | undefined;
  if (r?.via) {
    return {
      outcome: r.via === "free_intro" ? "free" : "paid",
      balanceCents: Number(r.pot_after ?? 0),
      freeLeft: Math.max(0, free - Number(r.free_after ?? free))
    };
  }
  // Nothing added: already in the library, not enough money, frozen, or no such family (read fresh, after any
  // request that held the lock has finished).
  const now = await db`
    SELECT h.pot_available_cents, h.frozen_at IS NOT NULL AS frozen, h.free_books_used,
           EXISTS (SELECT 1 FROM family_books f WHERE f.household_id = h.id AND f.book_id = ${opts.bookId}::uuid) AS owned
    FROM households h
    WHERE h.id = ${opts.householdId}::uuid
  `;
  const s = now[0] as { pot_available_cents: number; frozen: boolean; free_books_used: number; owned: boolean } | undefined;
  if (!s) return { outcome: "missing", balanceCents: 0, freeLeft: 0 };
  const balanceCents = Number(s.pot_available_cents);
  const freeLeft = Math.max(0, free - Number(s.free_books_used));
  if (s.owned) {
    // Make sure every kid has it (a kid added while this family bought it, or a class copy).
    await syncFamilyShelf({ householdId: opts.householdId });
    return { outcome: "owned", balanceCents, freeLeft };
  }
  if (s.frozen) return { outcome: "frozen", balanceCents, freeLeft };
  // P255: money was there but the kid already bought today's paid books.
  if (kidBuyer && freeLeft === 0 && balanceCents >= price && (await kidPaidBooksToday(opts.householdId, String(opts.childId))) >= kidCap) {
    return { outcome: "kid_daily_cap", balanceCents, freeLeft };
  }
  return { outcome: "short", balanceCents, freeLeft };
}

/** Whether this family could add one more book right now (checked before importing a new Gutenberg book). */
export async function familyBookStatus(householdId: string) {
  const db = sql();
  const rows = await db`
    SELECT pot_available_cents, frozen_at IS NOT NULL AS frozen, free_books_used
    FROM households WHERE id = ${householdId}::uuid
  `;
  const h = rows[0] as { pot_available_cents: number; frozen: boolean; free_books_used: number } | undefined;
  const balanceCents = Number(h?.pot_available_cents ?? 0);
  const freeLeft = Math.max(0, FREE_FAMILY_BOOKS - Number(h?.free_books_used ?? FREE_FAMILY_BOOKS));
  const frozen = Boolean(h?.frozen);
  return { balanceCents, freeLeft, frozen, canAdd: !!h && !frozen && (freeLeft > 0 || balanceCents >= SHOP_BOOK_PRICE_CENTS) };
}

/** Put the family's books on the shelf of one kid, or of every kid in a family. Safe to repeat. A class copy of a
 *  book the family owns becomes a family copy (so it stays when the class ends). */
export async function syncFamilyShelf(target: { childId: string } | { householdId: string }) {
  const db = sql();
  if ("childId" in target) {
    await db`
      INSERT INTO kid_books (child_id, book_id, purchased_by, source)
      SELECT c.id, f.book_id, 'parent', 'family'
      FROM children c
      JOIN family_books f ON f.household_id = c.household_id
      WHERE c.id = ${target.childId}::uuid
      ON CONFLICT (child_id, book_id) DO UPDATE SET source = 'family'
        WHERE kid_books.source IN ('class', 'legacy')
    `;
  } else {
    await db`
      INSERT INTO kid_books (child_id, book_id, purchased_by, source)
      SELECT c.id, f.book_id, 'parent', 'family'
      FROM children c
      JOIN family_books f ON f.household_id = c.household_id
      WHERE c.household_id = ${target.householdId}::uuid
      ON CONFLICT (child_id, book_id) DO UPDATE SET source = 'family'
        WHERE kid_books.source IN ('class', 'legacy')
    `;
  }
}

/** Books a kid's classes assign, as class copies (free for that student only). DRM or unavailable books are
 *  never given. A book already on the shelf keeps its row. */
export async function grantClassBooks(childId: string) {
  const db = sql();
  await db`
    INSERT INTO kid_books (child_id, book_id, purchased_by, source)
    SELECT DISTINCT e.child_id, a.book_id, 'self', 'class'
    FROM enrollments e
    JOIN assignments a ON a.class_id = e.class_id
    JOIN books b ON b.id = a.book_id
    WHERE e.child_id = ${childId}::uuid
      AND COALESCE(b.drm_required, false) = false
      AND COALESCE(b.license_status, 'available') = 'available'
      -- P550: only classes with kids from CLASS_COPY_MIN_HOUSEHOLDS parent households (see book-pricing.ts)
      AND (
        SELECT count(DISTINCT c.household_id)
        FROM enrollments ce JOIN children c ON c.id = ce.child_id
        WHERE ce.class_id = e.class_id AND c.household_id IS NOT NULL
      ) >= ${CLASS_COPY_MIN_HOUSEHOLDS}
    ON CONFLICT (child_id, book_id) DO NOTHING
  `;
}

/** Class copies leave the shelf once no class of the kid assigns the book any more, unless the family owns it.
 *  Reading progress rows are kept, so buying the book later picks up where the kid stopped. */
export async function pruneClassBooks(childIds: string[]) {
  if (!childIds.length) return;
  const db = sql();
  await db`
    DELETE FROM kid_books kb
    WHERE kb.source = 'class'
      AND kb.child_id = ANY(${childIds}::uuid[])
      AND NOT EXISTS (
        SELECT 1 FROM enrollments e JOIN assignments a ON a.class_id = e.class_id
        WHERE e.child_id = kb.child_id AND a.book_id = kb.book_id
          -- P571: and that class still has kids from CLASS_COPY_MIN_HOUSEHOLDS parent households (same rule as granting)
          AND (
            SELECT count(DISTINCT c2.household_id)
            FROM enrollments ce JOIN children c2 ON c2.id = ce.child_id
            WHERE ce.class_id = e.class_id AND c2.household_id IS NOT NULL
          ) >= ${CLASS_COPY_MIN_HOUSEHOLDS}
      )
      AND NOT EXISTS (
        SELECT 1 FROM family_books f JOIN children c ON c.household_id = f.household_id
        WHERE c.id = kb.child_id AND f.book_id = kb.book_id
      )
  `;
}

/** The kid home page's self-repair: family books on the shelf, current class books given, ended class books gone. */
export async function refreshKidShelf(childId: string) {
  await syncFamilyShelf({ childId });
  await grantClassBooks(childId);
  await pruneClassBooks([childId]);
}
