-- 0000_schema_version.sql
-- Records which migrations a database has had. Additive: a new table only; no existing table is touched.
-- Revert (only after the code that reads it is reverted, or while the code still has its DDL fallback):
--   DROP TABLE IF EXISTS schema_version;

-- stmt 1: schema_version
CREATE TABLE IF NOT EXISTS schema_version (
  version    integer PRIMARY KEY,
  name       text NOT NULL,
  applied_at timestamptz NOT NULL DEFAULT now(),
  applied_by text
);
