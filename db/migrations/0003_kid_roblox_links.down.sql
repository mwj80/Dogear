-- Undo for 0003_kid_roblox_links.sql. Run by hand (not by scripts/apply-migration.mjs).
-- Turn ROBLOX_PERKS_ENABLED off first. Linked kids' entries in the game DataStore are NOT removed by this; with the flag
-- still on and the keys set, unlink each kid in the app first if the game entries should go too.
DROP TABLE IF EXISTS kid_roblox_links;
DELETE FROM schema_version WHERE version = 3;
