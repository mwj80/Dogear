import { sql } from "./db";
import { ensureFamilyBooksSchema } from "./family-books";

/** Idempotent schema additions for the library / purchase feature. */
let ready: Promise<void> | null = null;

/**
 * Newest migration in db/migrations that this build needs (0001_baseline = 1). Raise it together with a new
 * db/migrations/000N_*.sql file, and apply that file to the database BEFORE the code that needs it is pushed.
 */
export const EXPECTED_SCHEMA_VERSION = 2; // P358: 0002_ledger_credit_once

/**
 * The schema version the database has recorded (0 = no schema_version table yet, or no rows). One cheap read.
 * Only "the table does not exist" counts as 0; any other error is thrown, like a failed DDL statement was.
 */
async function appliedSchemaVersion(db: ReturnType<typeof sql>): Promise<number> {
  try {
    const rows = (await db`SELECT COALESCE(MAX(version), 0)::int AS v FROM schema_version`) as { v: number }[];
    return Number(rows[0]?.v ?? 0);
  } catch (e) {
    const code = (e as { code?: string } | null)?.code;
    const msg = e instanceof Error ? e.message : "";
    if (code === "42P01" || /relation "schema_version" does not exist/i.test(msg)) return 0;
    throw e;
  }
}

async function run() {
  const db = sql();
  const have = await appliedSchemaVersion(db);
  // Migrated database: nothing to create, so no ALTER (and no exclusive lock) on a cold start.
  if (have >= EXPECTED_SCHEMA_VERSION) return;
  // Not migrated yet (or a rollback): the old per-start DDL, exactly as before. It writes no version row.
  console.warn(`schema_version ${have} < ${EXPECTED_SCHEMA_VERSION}: running the legacy ensureSchema DDL`);
  await apply(db);
}

async function apply(db: ReturnType<typeof sql>) {
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS age integer
  `;

  await db`
    ALTER TABLE children
    ALTER COLUMN household_id DROP NOT NULL
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS claim_code text -- unused since P134 (kept so a rollback still works)
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS children_claim_code_unique
    ON children (claim_code)
    WHERE claim_code IS NOT NULL
  `;

  await db`
    CREATE TABLE IF NOT EXISTS parent_notices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      message text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      dismissed boolean NOT NULL DEFAULT false
    )
  `;

  await db`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS clerk_user_id text
  `;
  await db`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_teacher boolean NOT NULL DEFAULT false
  `;
  await db`
    ALTER TABLE users ALTER COLUMN is_parent SET DEFAULT false
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS users_clerk_user_id_unique
    ON users (clerk_user_id)
    WHERE clerk_user_id IS NOT NULL
  `;

  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS price_cents integer NOT NULL DEFAULT 0
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS genre text
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS isbn text
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS publisher text
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'gutenberg'
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS drm_required boolean NOT NULL DEFAULT false
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS license_status text NOT NULL DEFAULT 'available'
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS series text
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS series_number integer
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS age_min integer
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS age_max integer
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS cover_url text
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS teaser text
  `;
  await db`
    ALTER TABLE books
    ADD COLUMN IF NOT EXISTS location_count integer
  `;

  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS books_isbn_unique
    ON books (isbn)
    WHERE isbn IS NOT NULL
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS can_self_purchase boolean NOT NULL DEFAULT false
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS can_browse_adult boolean NOT NULL DEFAULT false
  `;
  await db`
    ALTER TABLE rewards
    ADD COLUMN IF NOT EXISTS kid_hidden_at timestamptz
  `;
  await db`
    ALTER TABLE rewards
    ADD COLUMN IF NOT EXISTS used_at timestamptz
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS pin_hash text
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS show_reward_codes boolean NOT NULL DEFAULT false
  `;
  await db`
    ALTER TABLE classes
    ADD COLUMN IF NOT EXISTS code text
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS classes_code_unique
    ON classes (code)
    WHERE code IS NOT NULL
  `;
  await db`
    CREATE TABLE IF NOT EXISTS kid_books (
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      book_id uuid REFERENCES books(id) ON DELETE CASCADE,
      purchased_at timestamptz DEFAULT now(),
      purchased_by text NOT NULL CHECK (purchased_by IN ('parent', 'self')),
      PRIMARY KEY (child_id, book_id)
    )
  `;
  await db`
    CREATE TABLE IF NOT EXISTS book_purchases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid REFERENCES children(id) ON DELETE SET NULL,
      book_id uuid REFERENCES books(id) ON DELETE SET NULL,
      isbn text,
      price_cents integer NOT NULL,
      purchased_by text NOT NULL CHECK (purchased_by IN ('parent', 'self')),
      source text NOT NULL DEFAULT 'gutenberg',
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;

  await db`
    CREATE TABLE IF NOT EXISTS parent_progress (
      household_id uuid REFERENCES households(id) ON DELETE CASCADE,
      book_id uuid REFERENCES books(id) ON DELETE CASCADE,
      max_location integer NOT NULL DEFAULT 0,
      total_locations integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (household_id, book_id)
    )
  `;

  await db`
    CREATE TABLE IF NOT EXISTS kid_game_accounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      provider text NOT NULL,
      identifier text NOT NULL,
      created_at timestamptz DEFAULT now(),
      UNIQUE (child_id, provider)
    )
  `;
  await db`
    CREATE TABLE IF NOT EXISTS kid_game_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      provider text NOT NULL,
      identifier text NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      created_at timestamptz DEFAULT now()
    )
  `;
  await db`
    CREATE TABLE IF NOT EXISTS reward_releases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reward_id uuid REFERENCES rewards(id) ON DELETE CASCADE,
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      provider text NOT NULL,
      identifier text NOT NULL,
      face_value text NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'unmatched', 'failed', 'awaiting_funds')),
      created_at timestamptz DEFAULT now(),
      sent_at timestamptz,
      UNIQUE (reward_id)
    )
  `;
  await db`
    ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS code text
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'reward_releases_status_check'
          AND pg_get_constraintdef(oid) LIKE '%ordering%'
      ) THEN
        ALTER TABLE reward_releases DROP CONSTRAINT IF EXISTS reward_releases_status_check;
        ALTER TABLE reward_releases
          ADD CONSTRAINT reward_releases_status_check
          CHECK (status IN ('pending', 'sent', 'unmatched', 'failed', 'awaiting_funds', 'ordering'));
      END IF;
    END $$
  `;
  await db`
    ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0
  `;
  await db`
    ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS stripe_session_id text
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ledger_kind_check'
          AND pg_get_constraintdef(oid) LIKE '%adjust%'
      ) THEN
        ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_kind_check;
        ALTER TABLE ledger
          ADD CONSTRAINT ledger_kind_check
          CHECK (kind IN ('load', 'spend', 'adjust'));
      END IF;
    END $$
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ledger_reward_id_fkey'
          AND pg_get_constraintdef(oid) LIKE '%SET NULL%'
      ) THEN
        ALTER TABLE ledger DROP CONSTRAINT IF EXISTS ledger_reward_id_fkey;
        ALTER TABLE ledger
          ADD CONSTRAINT ledger_reward_id_fkey
          FOREIGN KEY (reward_id) REFERENCES rewards(id) ON DELETE SET NULL;
      END IF;
    END $$
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS ledger_stripe_session_unique
    ON ledger(stripe_session_id) WHERE stripe_session_id IS NOT NULL
  `;
  await db`
    ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS stripe_ref_id text
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS ledger_stripe_ref_unique
    ON ledger(stripe_ref_id) WHERE stripe_ref_id IS NOT NULL
  `;
  // P95: opaque Stripe card fingerprint of a load, cached by the admin review page to spot repeat cards.
  await db`
    ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS card_fingerprint text
  `;
  await db`
    CREATE INDEX IF NOT EXISTS ledger_card_fingerprint_idx
    ON ledger(card_fingerprint) WHERE card_fingerprint IS NOT NULL AND card_fingerprint <> ''
  `;
  await db`
    ALTER TABLE households
    ADD COLUMN IF NOT EXISTS family_code text
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS households_family_code_unique
    ON households(family_code) WHERE family_code IS NOT NULL
  `;
  // P250: one household per parent. Created on production by hand first (0 duplicates, logged in db-writes.md); here it
  // is a no-op. If a database had duplicates the index could not be built: that is logged and never blocks the app
  // (ensureHousehold then falls back to the plain insert).
  try {
    await db`
      CREATE UNIQUE INDEX IF NOT EXISTS households_parent_user_unique
      ON households(parent_user_id)
    `;
  } catch (e) {
    console.error("households_parent_user_unique not created", e instanceof Error ? e.message : e);
  }
  await db`
    CREATE TABLE IF NOT EXISTS kid_sign_in_attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await db`
    CREATE INDEX IF NOT EXISTS kid_sign_in_attempts_key_created
    ON kid_sign_in_attempts (key, created_at)
  `;

  await db`
    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS display_name text
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS failed_signins integer NOT NULL DEFAULT 0
  `;
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS locked_until timestamptz
  `;
  await db`
    ALTER TABLE progress
    ADD COLUMN IF NOT EXISTS current_cfi text
  `;
  await db`
    ALTER TABLE progress
    ADD COLUMN IF NOT EXISTS max_advanced_at timestamptz
  `;
  // P124: the child-wide reading-credit clock (compare-and-set target in saveProgressCore).
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS last_credit_at timestamptz
  `;
  // P90: freeze after a dispute or early fraud warning, canceled gift cards, and
  // money records kept after account deletion.
  await db`
    ALTER TABLE households
    ADD COLUMN IF NOT EXISTS frozen_at timestamptz
  `;
  await db`
    ALTER TABLE households
    ADD COLUMN IF NOT EXISTS frozen_reason text
  `;
  await db`
    ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS canceled_at timestamptz
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'reward_releases_status_check'
          AND pg_get_constraintdef(oid) LIKE '%canceled%'
      ) THEN
        ALTER TABLE reward_releases DROP CONSTRAINT IF EXISTS reward_releases_status_check;
        ALTER TABLE reward_releases
          ADD CONSTRAINT reward_releases_status_check
          CHECK (status IN ('pending', 'sent', 'unmatched', 'failed', 'awaiting_funds', 'ordering', 'canceled'));
      END IF;
    END $$
  `;
  await db`
    CREATE TABLE IF NOT EXISTS money_records_archive (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      household_id uuid,
      user_email text,
      clerk_user_id text,
      source text NOT NULL,
      record jsonb NOT NULL,
      archived_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  // P91: funds hold, held gift cards (first-payout review, daily cap), review trail.
  await db`
    ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS available_at timestamptz
  `;
  // P189: a large load waiting for admin review ('pending'), or approved after review ('approved').
  await db`
    ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS load_review text
  `;
  // P196: when a parent last changed the family time zone (NULL = never saved one).
  await db`
    ALTER TABLE households
    ADD COLUMN IF NOT EXISTS time_zone_saved_at timestamptz
  `;
  await db`
    ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS ordered_at timestamptz,
    ADD COLUMN IF NOT EXISTS amount_cents integer,
    ADD COLUMN IF NOT EXISTS held_until timestamptz,
    ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
    ADD COLUMN IF NOT EXISTS review_result text
  `;
  await db`
    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'reward_releases_status_check'
          AND pg_get_constraintdef(oid) LIKE '%held%'
      ) THEN
        ALTER TABLE reward_releases DROP CONSTRAINT IF EXISTS reward_releases_status_check;
        ALTER TABLE reward_releases
          ADD CONSTRAINT reward_releases_status_check
          CHECK (status IN ('pending', 'sent', 'unmatched', 'failed', 'awaiting_funds', 'ordering', 'canceled', 'held'));
      END IF;
    END $$
  `;
  await db`
    CREATE TABLE IF NOT EXISTS book_files (
      url text PRIMARY KEY,
      content bytea NOT NULL,
      size_bytes integer NOT NULL,
      stored_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  // P132: teens sign in with username + PIN.
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS username text,
    ADD COLUMN IF NOT EXISTS linked_at timestamptz
  `;
  await db`
    CREATE UNIQUE INDEX IF NOT EXISTS children_username_lower_unique
    ON children (lower(username))
    WHERE username IS NOT NULL
  `;
  // P133: one-time parent link codes (hash only, 24 hours, single use).
  await db`
    CREATE TABLE IF NOT EXISTS parent_link_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      used_by_household uuid
    )
  `;
  // P135: one-time PIN reset codes an admin makes for a kid (hash only, 24 hours, single use). Rows are
  // kept as the audit log: who made it (admin Clerk id), when, and when it was used or replaced.
  await db`
    CREATE TABLE IF NOT EXISTS pin_reset_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      canceled_at timestamptz
    )
  `;
  await db`
    CREATE INDEX IF NOT EXISTS pin_reset_codes_child_at
    ON pin_reset_codes (child_id, created_at DESC)
  `;
  // P138: shared family devices ("remember this device"); hash of the device token only.
  await db`
    CREATE TABLE IF NOT EXISTS family_devices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      label text,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked_at timestamptz
    )
  `;
  // P140: a parent can change a kid's username (3 per kid per 30 days). The old name is held for 30 days
  // so nobody else can take it right away; every change is logged.
  await db`
    CREATE TABLE IF NOT EXISTS username_changes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      old_username text NOT NULL,
      new_username text NOT NULL,
      changed_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  await db`
    CREATE INDEX IF NOT EXISTS username_changes_child_at ON username_changes (child_id, created_at DESC)
  `;
  await db`
    CREATE TABLE IF NOT EXISTS username_holds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      username text NOT NULL,
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      held_until timestamptz NOT NULL
    )
  `;
  await db`
    CREATE INDEX IF NOT EXISTS username_holds_username ON username_holds (username, held_until)
  `;
  // P141: a kid's chosen avatar (a key from lib/avatars).
  await db`
    ALTER TABLE children
    ADD COLUMN IF NOT EXISTS avatar text
  `;
  // P142: optional reason on username changes (admins fill it in; parents and teens leave it empty)
  // and a log of holds an admin released early.
  await db`
    ALTER TABLE username_changes
    ADD COLUMN IF NOT EXISTS reason text
  `;
  await db`
    CREATE TABLE IF NOT EXISTS username_hold_releases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      hold_id uuid,
      username text NOT NULL,
      child_id uuid NOT NULL,
      released_by text NOT NULL,
      reason text NOT NULL,
      released_at timestamptz NOT NULL DEFAULT now()
    )
  `;
  // P134: the P131 claim_code_reveals table is no longer created (claim codes are gone); an existing
  // table is left in place.
  // P234: family book ownership (family_books, the free-book counter, and where each shelf row came from).
  await ensureFamilyBooksSchema(db);
  // P358 (= db/migrations/0002): one cancel credit per reward. Never allowed to stop the app: if old duplicate rows ever
  // made the index impossible, creditBack still works (its NOT EXISTS check is unchanged), so log and go on.
  try {
    await db`
      CREATE UNIQUE INDEX IF NOT EXISTS ledger_cancel_credit_once
      ON ledger (reward_id)
      WHERE note = 'Gift card canceled after freeze (credit)' AND reward_id IS NOT NULL
    `;
  } catch (e) {
    console.error("ledger_cancel_credit_once index not created", e instanceof Error ? e.message : e);
  }
}

export function ensureSchema() {
  return (ready ??= run().catch((e) => {
    ready = null;
    throw e;
  }));
}
