#!/usr/bin/env node
// Applies one db/migrations/*.sql file to the database in DATABASE_URL, ONE STATEMENT AT A TIME.
// Each statement runs in its own short transaction with `SET LOCAL lock_timeout = '3s'`, so it gives up
// (and can simply be re-run: every statement is idempotent) instead of queuing behind a long query and
// blocking live requests. The file's last statement records the schema_version row.
//
//   DATABASE_URL=... node scripts/apply-migration.mjs db/migrations/0001_baseline.sql          (dry run: prints host + statement count)
//   DATABASE_URL=... node scripts/apply-migration.mjs db/migrations/0001_baseline.sql --yes    (applies)
//
// Statements start at a line beginning with "-- stmt" (see the migration files). Needs @neondatabase/serverless.
import fs from "node:fs";
import { neon } from "@neondatabase/serverless";

const file = process.argv[2];
const yes = process.argv.includes("--yes");
const url = process.env.DATABASE_URL;
if (!file || !url) {
  console.error("usage: DATABASE_URL=... node scripts/apply-migration.mjs <file.sql> [--yes]");
  process.exit(2);
}
const text = fs.readFileSync(file, "utf8");
const stmts = text
  .split(/^-- stmt .*$/m)
  .slice(1)
  .map((s) => s.trim())
  .filter(Boolean);
const host = new URL(url).host.replace(/^[^.]+/, (m) => m.slice(0, 6) + "…");
console.log(`${file}: ${stmts.length} statements; database host ${host}; ${yes ? "APPLYING" : "dry run (add --yes to apply)"}`);
if (!yes) process.exit(0);

const sql = neon(url);
let n = 0;
for (const stmt of stmts) {
  n++;
  const t0 = Date.now();
  try {
    await sql.transaction([sql("SET LOCAL lock_timeout = '3s'"), sql(stmt)]);
  } catch (e) {
    console.error(`statement ${n}/${stmts.length} FAILED after ${Date.now() - t0} ms: ${e instanceof Error ? e.message : e}`);
    console.error("Stopped. Nothing after this statement was run. Every statement is idempotent: fix the cause and re-run.");
    process.exit(1);
  }
  console.log(`ok ${n}/${stmts.length} (${Date.now() - t0} ms)`);
}
console.log("done");
