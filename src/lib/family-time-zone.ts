import { sql } from "./db";
import { DEFAULT_TIME_ZONE, safeTimeZone } from "./today";

/**
 * P186: the time zone a kid's reading days follow. The family's zone is the one saved on the
 * household's oldest kid (children.timezone, default America/New_York); the parent saves one zone for
 * every kid at once. A kid with no family yet uses their own row.
 */
export async function childTimeZone(childId: string): Promise<string> {
  try {
    const rows = await sql()`
      SELECT COALESCE(
        (SELECT o.timezone FROM children o
         WHERE c.household_id IS NOT NULL AND o.household_id = c.household_id
         ORDER BY o.created_at, o.id LIMIT 1),
        c.timezone
      ) AS timezone
      FROM children c WHERE c.id = ${childId}::uuid LIMIT 1
    `;
    return safeTimeZone((rows[0] as { timezone?: string } | undefined)?.timezone);
  } catch (err) {
    console.error("child time zone read failed", err instanceof Error ? err.message : err);
    return DEFAULT_TIME_ZONE;
  }
}

/** Every distinct zone saved on the household's kids (oldest kid first), or [] when there are no kids. */
export async function householdTimeZones(householdId: string): Promise<string[]> {
  try {
    const rows = (await sql()`
      SELECT timezone FROM children WHERE household_id = ${householdId}::uuid ORDER BY created_at, id
    `) as { timezone?: string }[];
    return [...new Set(rows.map((r) => safeTimeZone(r.timezone)))];
  } catch (err) {
    console.error("household time zone read failed", err instanceof Error ? err.message : err);
    return [];
  }
}

/** The zone the family's shared views (parent dashboard) use: the oldest kid's, else America/New_York. */
export async function householdTimeZone(householdId: string): Promise<string> {
  return (await householdTimeZones(householdId))[0] ?? DEFAULT_TIME_ZONE;
}
