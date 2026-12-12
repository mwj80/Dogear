-- 0003_kid_roblox_links.sql  (Roblox perks, v1; Matt approved "staging first, switched off" Dec 12, 2026)
-- A parent links a kid's Roblox account (the parent types the username, LitLoot resolves it to Roblox's numeric user id,
-- the parent confirms and ticks a consent box). LitLoot then writes that user id into the LitLoot obby's DataStore
-- (Open Cloud), so the game can give the pirate hat and bonus levels. The game never calls LitLoot.
-- The code reads this table ONLY when ROBLOX_PERKS_ENABLED=1, so a database without it is fine while the flag is off.
-- Additive: one new table and its indexes; no existing table, column or row is changed.
-- EXPECTED_SCHEMA_VERSION in src/lib/ensure-schema.ts is deliberately NOT raised (the feature is behind a flag; raising
-- it would make a database at version 2 run the legacy DDL on every cold start).
-- Apply with scripts/apply-migration.mjs (one statement per transaction, lock_timeout 3s). The version row is last.
-- Undo: db/migrations/0003_kid_roblox_links.down.sql (DROP TABLE IF EXISTS kid_roblox_links; DELETE FROM schema_version WHERE version = 3;)

-- stmt 1: the link table (one Roblox account per kid, one kid per Roblox account)
CREATE TABLE IF NOT EXISTS kid_roblox_links (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      child_id uuid NOT NULL UNIQUE REFERENCES children(id) ON DELETE CASCADE,
      roblox_user_id bigint NOT NULL UNIQUE,
      roblox_username text,
      consent_parent_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
      consented_at timestamptz,
      consent_method text,
      created_at timestamptz NOT NULL DEFAULT now(),
      last_push_status text,
      last_push_at timestamptz
    );

-- stmt 2: schema_version row (LAST)
INSERT INTO schema_version (version, name, applied_by)
VALUES (3, 'kid_roblox_links (Roblox perks, flag ROBLOX_PERKS_ENABLED)', current_user)
ON CONFLICT (version) DO NOTHING;
