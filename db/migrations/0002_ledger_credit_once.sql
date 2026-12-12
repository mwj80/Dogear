-- 0002_ledger_credit_once.sql  (P358)
-- One "gift card canceled, money back to the family pot" credit per reward, enforced by the database.
-- creditBack() (src/lib/fraud.ts) already skips a reward that has the credit (NOT EXISTS), but two calls at the same moment
-- (an admin double-clicking Reject, or a retried request) could both pass that check. With this index the second insert
-- is a conflict, and creditBack's ON CONFLICT DO NOTHING turns it into "already credited". That makes it safe for
-- rejectRelease to repeat a credit it may have missed.
-- Additive: one new partial unique index; no table, column or row is changed. Pre-check (must return 0 rows first):
--   SELECT reward_id, count(*) FROM ledger WHERE note = 'Gift card canceled after freeze (credit)' AND reward_id IS NOT NULL
--   GROUP BY reward_id HAVING count(*) > 1;
-- Apply with scripts/apply-migration.mjs (one statement per transaction, lock_timeout 3s). The version row is last.
-- Revert (database): DROP INDEX IF EXISTS ledger_cancel_credit_once; DELETE FROM schema_version WHERE version = 2;
--   (the code works without the index: ON CONFLICT DO NOTHING with no target is then a no-op, exactly today's behavior)

-- stmt 1: one cancel credit per reward
CREATE UNIQUE INDEX IF NOT EXISTS ledger_cancel_credit_once
    ON ledger (reward_id)
    WHERE note = 'Gift card canceled after freeze (credit)' AND reward_id IS NOT NULL;

-- stmt 2: schema_version row (LAST)
INSERT INTO schema_version (version, name, applied_by)
VALUES (2, 'ledger: one cancel credit per reward (P358)', 'migration')
ON CONFLICT (version) DO NOTHING;
