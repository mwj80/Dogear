-- 0001_baseline.sql
-- Baseline for the one-time migration that replaces the per-cold-start DDL in src/lib/ensure-schema.ts.
-- Contents, in this order (every statement is idempotent; running the file twice changes nothing):
--   1. the 84 statements of ensureSchema() (ensure-schema.ts at c38b2a4, P344)
--   2. the 6 statements of ensureFamilyBooksSchema() (family-books.ts)
--   3. page_log (from ensurePageLog() in page-log.ts)
--   4. the P264 offline-credit objects (applied by hand to production on 2026-12-10; same text as
--      prompts/209-p264-candidate/migration.sql, minus BEGIN/COMMIT)
--   5. the schema_version row for version 1
-- Prerequisite: the base tables from docs/schema.sql (users, households, children, ...) and pgcrypto.
-- Apply ONE STATEMENT AT A TIME (scripts/apply-migration.mjs does this with lock_timeout 3s); each statement
-- starts at a line beginning with "-- stmt". The version row is last on purpose.
-- Objects that exist in production but are NOT created here, on purpose (left alone): households.allow_adult_titles,
-- claim_code_reveals, kid_books_backup_p172, ledger_reward_ids_backup_20261201, reward_releases_backup_20261201,
-- rewards_backup_20261201, and the extra unique index users_clerk_user_id_key.

-- stmt 1: ensure-schema.ts:13
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS age integer;

-- stmt 2: ensure-schema.ts:18
ALTER TABLE children
    ALTER COLUMN household_id DROP NOT NULL;

-- stmt 3: ensure-schema.ts:22
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS claim_code text;

-- stmt 4: ensure-schema.ts:26
CREATE UNIQUE INDEX IF NOT EXISTS children_claim_code_unique
    ON children (claim_code)
    WHERE claim_code IS NOT NULL;

-- stmt 5: ensure-schema.ts:32
CREATE TABLE IF NOT EXISTS parent_notices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      message text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      dismissed boolean NOT NULL DEFAULT false
    );

-- stmt 6: ensure-schema.ts:42
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS clerk_user_id text;

-- stmt 7: ensure-schema.ts:46
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_teacher boolean NOT NULL DEFAULT false;

-- stmt 8: ensure-schema.ts:50
ALTER TABLE users ALTER COLUMN is_parent SET DEFAULT false;

-- stmt 9: ensure-schema.ts:53
CREATE UNIQUE INDEX IF NOT EXISTS users_clerk_user_id_unique
    ON users (clerk_user_id)
    WHERE clerk_user_id IS NOT NULL;

-- stmt 10: ensure-schema.ts:59
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS price_cents integer NOT NULL DEFAULT 0;

-- stmt 11: ensure-schema.ts:63
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS genre text;

-- stmt 12: ensure-schema.ts:67
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS isbn text;

-- stmt 13: ensure-schema.ts:71
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS publisher text;

-- stmt 14: ensure-schema.ts:75
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'gutenberg';

-- stmt 15: ensure-schema.ts:79
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS drm_required boolean NOT NULL DEFAULT false;

-- stmt 16: ensure-schema.ts:83
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS license_status text NOT NULL DEFAULT 'available';

-- stmt 17: ensure-schema.ts:87
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS series text;

-- stmt 18: ensure-schema.ts:91
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS series_number integer;

-- stmt 19: ensure-schema.ts:95
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS age_min integer;

-- stmt 20: ensure-schema.ts:99
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS age_max integer;

-- stmt 21: ensure-schema.ts:103
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS cover_url text;

-- stmt 22: ensure-schema.ts:107
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS teaser text;

-- stmt 23: ensure-schema.ts:111
ALTER TABLE books
    ADD COLUMN IF NOT EXISTS location_count integer;

-- stmt 24: ensure-schema.ts:116
CREATE UNIQUE INDEX IF NOT EXISTS books_isbn_unique
    ON books (isbn)
    WHERE isbn IS NOT NULL;

-- stmt 25: ensure-schema.ts:121
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS can_self_purchase boolean NOT NULL DEFAULT false;

-- stmt 26: ensure-schema.ts:125
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS can_browse_adult boolean NOT NULL DEFAULT false;

-- stmt 27: ensure-schema.ts:129
ALTER TABLE rewards
    ADD COLUMN IF NOT EXISTS kid_hidden_at timestamptz;

-- stmt 28: ensure-schema.ts:133
ALTER TABLE rewards
    ADD COLUMN IF NOT EXISTS used_at timestamptz;

-- stmt 29: ensure-schema.ts:137
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS pin_hash text;

-- stmt 30: ensure-schema.ts:141
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS show_reward_codes boolean NOT NULL DEFAULT false;

-- stmt 31: ensure-schema.ts:145
ALTER TABLE classes
    ADD COLUMN IF NOT EXISTS code text;

-- stmt 32: ensure-schema.ts:149
CREATE UNIQUE INDEX IF NOT EXISTS classes_code_unique
    ON classes (code)
    WHERE code IS NOT NULL;

-- stmt 33: ensure-schema.ts:154
CREATE TABLE IF NOT EXISTS kid_books (
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      book_id uuid REFERENCES books(id) ON DELETE CASCADE,
      purchased_at timestamptz DEFAULT now(),
      purchased_by text NOT NULL CHECK (purchased_by IN ('parent', 'self')),
      PRIMARY KEY (child_id, book_id)
    );

-- stmt 34: ensure-schema.ts:163
CREATE TABLE IF NOT EXISTS book_purchases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid REFERENCES children(id) ON DELETE SET NULL,
      book_id uuid REFERENCES books(id) ON DELETE SET NULL,
      isbn text,
      price_cents integer NOT NULL,
      purchased_by text NOT NULL CHECK (purchased_by IN ('parent', 'self')),
      source text NOT NULL DEFAULT 'gutenberg',
      created_at timestamptz NOT NULL DEFAULT now()
    );

-- stmt 35: ensure-schema.ts:176
CREATE TABLE IF NOT EXISTS parent_progress (
      household_id uuid REFERENCES households(id) ON DELETE CASCADE,
      book_id uuid REFERENCES books(id) ON DELETE CASCADE,
      max_location integer NOT NULL DEFAULT 0,
      total_locations integer NOT NULL DEFAULT 0,
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (household_id, book_id)
    );

-- stmt 36: ensure-schema.ts:187
CREATE TABLE IF NOT EXISTS kid_game_accounts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      provider text NOT NULL,
      identifier text NOT NULL,
      created_at timestamptz DEFAULT now(),
      UNIQUE (child_id, provider)
    );

-- stmt 37: ensure-schema.ts:197
CREATE TABLE IF NOT EXISTS kid_game_requests (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid REFERENCES children(id) ON DELETE CASCADE,
      provider text NOT NULL,
      identifier text NOT NULL,
      status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      created_at timestamptz DEFAULT now()
    );

-- stmt 38: ensure-schema.ts:207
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
    );

-- stmt 39: ensure-schema.ts:221
ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS code text;

-- stmt 40: ensure-schema.ts:225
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
    END $$;

-- stmt 41: ensure-schema.ts:240
ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS retry_count integer NOT NULL DEFAULT 0;

-- stmt 42: ensure-schema.ts:244
ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS stripe_session_id text;

-- stmt 43: ensure-schema.ts:248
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
    END $$;

-- stmt 44: ensure-schema.ts:263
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
    END $$;

-- stmt 45: ensure-schema.ts:278
CREATE UNIQUE INDEX IF NOT EXISTS ledger_stripe_session_unique
    ON ledger(stripe_session_id) WHERE stripe_session_id IS NOT NULL;

-- stmt 46: ensure-schema.ts:282
ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS stripe_ref_id text;

-- stmt 47: ensure-schema.ts:286
CREATE UNIQUE INDEX IF NOT EXISTS ledger_stripe_ref_unique
    ON ledger(stripe_ref_id) WHERE stripe_ref_id IS NOT NULL;

-- stmt 48: ensure-schema.ts:291
ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS card_fingerprint text;

-- stmt 49: ensure-schema.ts:295
CREATE INDEX IF NOT EXISTS ledger_card_fingerprint_idx
    ON ledger(card_fingerprint) WHERE card_fingerprint IS NOT NULL AND card_fingerprint <> '';

-- stmt 50: ensure-schema.ts:299
ALTER TABLE households
    ADD COLUMN IF NOT EXISTS family_code text;

-- stmt 51: ensure-schema.ts:303
CREATE UNIQUE INDEX IF NOT EXISTS households_family_code_unique
    ON households(family_code) WHERE family_code IS NOT NULL;

-- stmt 52: ensure-schema.ts:311
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS households_parent_user_unique ON households(parent_user_id);
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'households_parent_user_unique not created: duplicate parent_user_id rows';
END $$;

-- stmt 53: ensure-schema.ts:318
CREATE TABLE IF NOT EXISTS kid_sign_in_attempts (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      key text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

-- stmt 54: ensure-schema.ts:325
CREATE INDEX IF NOT EXISTS kid_sign_in_attempts_key_created
    ON kid_sign_in_attempts (key, created_at);

-- stmt 55: ensure-schema.ts:330
ALTER TABLE users
    ADD COLUMN IF NOT EXISTS display_name text;

-- stmt 56: ensure-schema.ts:334
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS failed_signins integer NOT NULL DEFAULT 0;

-- stmt 57: ensure-schema.ts:338
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS locked_until timestamptz;

-- stmt 58: ensure-schema.ts:342
ALTER TABLE progress
    ADD COLUMN IF NOT EXISTS current_cfi text;

-- stmt 59: ensure-schema.ts:346
ALTER TABLE progress
    ADD COLUMN IF NOT EXISTS max_advanced_at timestamptz;

-- stmt 60: ensure-schema.ts:351
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS last_credit_at timestamptz;

-- stmt 61: ensure-schema.ts:357
ALTER TABLE households
    ADD COLUMN IF NOT EXISTS frozen_at timestamptz;

-- stmt 62: ensure-schema.ts:361
ALTER TABLE households
    ADD COLUMN IF NOT EXISTS frozen_reason text;

-- stmt 63: ensure-schema.ts:365
ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS canceled_at timestamptz;

-- stmt 64: ensure-schema.ts:369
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
    END $$;

-- stmt 65: ensure-schema.ts:384
CREATE TABLE IF NOT EXISTS money_records_archive (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      household_id uuid,
      user_email text,
      clerk_user_id text,
      source text NOT NULL,
      record jsonb NOT NULL,
      archived_at timestamptz NOT NULL DEFAULT now()
    );

-- stmt 66: ensure-schema.ts:396
ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS available_at timestamptz;

-- stmt 67: ensure-schema.ts:401
ALTER TABLE ledger
    ADD COLUMN IF NOT EXISTS load_review text;

-- stmt 68: ensure-schema.ts:406
ALTER TABLE households
    ADD COLUMN IF NOT EXISTS time_zone_saved_at timestamptz;

-- stmt 69: ensure-schema.ts:410
ALTER TABLE reward_releases
    ADD COLUMN IF NOT EXISTS ordered_at timestamptz,
    ADD COLUMN IF NOT EXISTS amount_cents integer,
    ADD COLUMN IF NOT EXISTS held_until timestamptz,
    ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
    ADD COLUMN IF NOT EXISTS review_result text;

-- stmt 70: ensure-schema.ts:418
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
    END $$;

-- stmt 71: ensure-schema.ts:433
CREATE TABLE IF NOT EXISTS book_files (
      url text PRIMARY KEY,
      content bytea NOT NULL,
      size_bytes integer NOT NULL,
      stored_at timestamptz NOT NULL DEFAULT now()
    );

-- stmt 72: ensure-schema.ts:442
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS username text,
    ADD COLUMN IF NOT EXISTS linked_at timestamptz;

-- stmt 73: ensure-schema.ts:447
CREATE UNIQUE INDEX IF NOT EXISTS children_username_lower_unique
    ON children (lower(username))
    WHERE username IS NOT NULL;

-- stmt 74: ensure-schema.ts:453
CREATE TABLE IF NOT EXISTS parent_link_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      used_by_household uuid
    );

-- stmt 75: ensure-schema.ts:466
CREATE TABLE IF NOT EXISTS pin_reset_codes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      code_hash text NOT NULL UNIQUE,
      created_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      expires_at timestamptz NOT NULL,
      used_at timestamptz,
      canceled_at timestamptz
    );

-- stmt 76: ensure-schema.ts:478
CREATE INDEX IF NOT EXISTS pin_reset_codes_child_at
    ON pin_reset_codes (child_id, created_at DESC);

-- stmt 77: ensure-schema.ts:483
CREATE TABLE IF NOT EXISTS family_devices (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE,
      label text,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked_at timestamptz
    );

-- stmt 78: ensure-schema.ts:496
CREATE TABLE IF NOT EXISTS username_changes (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      old_username text NOT NULL,
      new_username text NOT NULL,
      changed_by text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now()
    );

-- stmt 79: ensure-schema.ts:506
CREATE INDEX IF NOT EXISTS username_changes_child_at ON username_changes (child_id, created_at DESC);

-- stmt 80: ensure-schema.ts:509
CREATE TABLE IF NOT EXISTS username_holds (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      username text NOT NULL,
      child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
      held_until timestamptz NOT NULL
    );

-- stmt 81: ensure-schema.ts:517
CREATE INDEX IF NOT EXISTS username_holds_username ON username_holds (username, held_until);

-- stmt 82: ensure-schema.ts:521
ALTER TABLE children
    ADD COLUMN IF NOT EXISTS avatar text;

-- stmt 83: ensure-schema.ts:527
ALTER TABLE username_changes
    ADD COLUMN IF NOT EXISTS reason text;

-- stmt 84: ensure-schema.ts:531
CREATE TABLE IF NOT EXISTS username_hold_releases (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      hold_id uuid,
      username text NOT NULL,
      child_id uuid NOT NULL,
      released_by text NOT NULL,
      reason text NOT NULL,
      released_at timestamptz NOT NULL DEFAULT now()
    );

-- stmt 85: family-books.ts:9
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
    END $$;

-- stmt 86: family-books.ts:25
DO $$
    BEGIN
      ALTER TABLE households ADD COLUMN IF NOT EXISTS free_books_used integer NOT NULL DEFAULT 0;
    EXCEPTION WHEN duplicate_column OR unique_violation THEN NULL;
    END $$;

-- stmt 87: family-books.ts:32
DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'households_free_books_used_range') THEN
        ALTER TABLE households
          ADD CONSTRAINT households_free_books_used_range CHECK (free_books_used BETWEEN 0 AND 2);
      END IF;
    EXCEPTION WHEN duplicate_object OR duplicate_table OR unique_violation THEN NULL;
    END $$;

-- stmt 88: family-books.ts:42
DO $$
    BEGIN
      ALTER TABLE kid_books ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy';
    EXCEPTION WHEN duplicate_column OR unique_violation THEN NULL;
    END $$;

-- stmt 89: family-books.ts:49
DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kid_books_source_check') THEN
        ALTER TABLE kid_books
          ADD CONSTRAINT kid_books_source_check CHECK (source IN ('legacy', 'family', 'class', 'starter'));
      END IF;
    EXCEPTION WHEN duplicate_object OR duplicate_table OR unique_violation THEN NULL;
    END $$;

-- stmt 90: family-books.ts:59
DO $$
    BEGIN
      CREATE INDEX IF NOT EXISTS kid_books_book_idx ON kid_books (book_id);
    EXCEPTION WHEN duplicate_table OR duplicate_object OR unique_violation THEN NULL;
    END $$;

-- stmt 91: page-log.ts (ensurePageLog)
CREATE TABLE IF NOT EXISTS page_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  day date NOT NULL DEFAULT CURRENT_DATE,
  pages int NOT NULL DEFAULT 0,
  UNIQUE (child_id, book_id, day)
);

-- stmt 92: P264 offline credit
ALTER TABLE households ADD COLUMN IF NOT EXISTS offline_credit_off boolean NOT NULL DEFAULT false;

-- stmt 93: P264 offline credit
CREATE TABLE IF NOT EXISTS offline_grants (
  id uuid PRIMARY KEY,
  child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  nonce text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  redeemed_at timestamptz,
  retired_at timestamptz,
  credited integer
);

-- stmt 94: P264 offline credit
CREATE INDEX IF NOT EXISTS offline_grants_child_idx ON offline_grants (child_id, issued_at);

-- stmt 95: P264 offline credit
CREATE UNIQUE INDEX IF NOT EXISTS offline_grants_open_one_per_book
  ON offline_grants (child_id, book_id) WHERE redeemed_at IS NULL AND retired_at IS NULL;

-- stmt 96: P264 offline credit
CREATE TABLE IF NOT EXISTS offline_credit_days (
  child_id uuid NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  day date NOT NULL,
  credited integer NOT NULL DEFAULT 0 CHECK (credited >= 0 AND credited <= 90),
  clock_at timestamptz,
  PRIMARY KEY (child_id, day)
);

-- stmt 97: schema_version row (LAST)
INSERT INTO schema_version (version, name, applied_by)
VALUES (1, 'baseline: ensure-schema through P344 + page_log + P264 offline', 'migration')
ON CONFLICT (version) DO NOTHING;
