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

/**
 * P368: childTimeZone for many kids in one read (same rule: the family's zone is the oldest kid's, else the
 * kid's own). A kid missing from the result, or any read failure, means the caller uses America/New_York.
 */
export async function childTimeZones(childIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(childIds)].filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
  if (ids.length === 0) return out;
  try {
    const rows = (await sql()`
      SELECT c.id::text AS id,
             COALESCE(
               (SELECT o.timezone FROM children o
                WHERE c.household_id IS NOT NULL AND o.household_id = c.household_id
                ORDER BY o.created_at, o.id LIMIT 1),
               c.timezone
             ) AS timezone
      FROM children c WHERE c.id = ANY(${ids}::uuid[])
    `) as { id: string; timezone?: string }[];
    for (const r of rows) out.set(r.id, safeTimeZone(r.timezone));
  } catch (err) {
    console.error("child time zones read failed", err instanceof Error ? err.message : err);
  }
  return out;
}

/** The zone the family's shared views (parent dashboard) use: the oldest kid's, else America/New_York. */
export async function householdTimeZone(householdId: string): Promise<string> {
  return (await householdTimeZones(householdId))[0] ?? DEFAULT_TIME_ZONE;
}

/** P196/P204: how many days must pass between family time zone changes (the first save is free). */
export const TIME_ZONE_CHANGE_DAYS = 30;

/** "January 8, 2027" for a timestamp (America/New_York), used when telling a parent when a change is allowed. */
export function timeZoneChangeDateLabel(ts: string) {
  return new Date(ts).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "long", day: "numeric", year: "numeric" });
}

/**
 * P204: when the family time zone can next be changed, or null if it can be changed now (never saved,
 * or the last change is 30+ days old). Read only. Same rule as saveFamilyTimeZone, which enforces it.
 */
export async function timeZoneLockedUntil(householdId: string): Promise<string | null> {
  try {
    const rows = (await sql()`
      SELECT (time_zone_saved_at + make_interval(days => ${TIME_ZONE_CHANGE_DAYS}))::text AS until
      FROM households
      WHERE id = ${householdId}::uuid AND time_zone_saved_at > now() - make_interval(days => ${TIME_ZONE_CHANGE_DAYS})
    `) as { until?: string }[];
    return rows[0]?.until ? String(rows[0].until) : null;
  } catch {
    return null;
  }
}
