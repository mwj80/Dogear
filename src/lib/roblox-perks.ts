import { sql } from "./db";

/**
 * Roblox perks (v1, Dec 12, 2026). Off unless ROBLOX_PERKS_ENABLED=1. With the flag off nothing here queries the
 * database or calls Roblox, and the kid_roblox_links table (db/migrations/0003) is never read, so a database without
 * it is fine.
 *
 * Push model: LitLoot writes { perks: [...] } into the LitLoot obby's standard DataStore through Open Cloud
 * (PATCH /cloud/v2/universes/{universe}/data-stores/{store}/entries/{userId}?allowMissing=true, DELETE on unlink;
 * https://create.roblox.com/docs/cloud/reference/features/storage.md). Key = the Roblox user id as text. The game
 * reads its own DataStore and never calls LitLoot. Needs ROBLOX_OPEN_CLOUD_KEY (scopes universe-datastores
 * objects:create, :update, :delete), ROBLOX_UNIVERSE_ID and ROBLOX_DATASTORE_NAME; any missing = a logged no-op.
 * A push failure is logged and recorded on the link row; it never stops the parent's action.
 */
export const ROBLOX_PERKS = ["pirate_hat", "bonus_levels"] as const;
export const ROBLOX_CONSENT_METHOD = "parent_checkbox_v1";
const TIMEOUT_MS = 5000;

export function robloxPerksEnabled(): boolean {
  return process.env.ROBLOX_PERKS_ENABLED === "1";
}

/** Roblox usernames: 3 to 20 letters, digits and at most one underscore (not first or last). Checked loosely here. */
export function robloxUsernameProblem(name: string): string | null {
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name) || name.startsWith("_") || name.endsWith("_")) {
    return "Enter the Roblox username (3 to 20 letters, numbers or _), not the display name.";
  }
  return null;
}

/** A Roblox user id as text: digits only, 1 to 15 long (no leading zero). Returns null for anything else. */
export function robloxUserId(raw: unknown): string | null {
  const s = String(raw ?? "").trim();
  return /^[1-9][0-9]{0,14}$/.test(s) ? s : null;
}

export type RobloxUser = { id: string; name: string; displayName: string };
export type LookupResult = { ok: true; user: RobloxUser | null } | { ok: false; reason: "limited" | "failed" };

function fetcher(): typeof fetch {
  return ((globalThis as { __ROBLOX_FETCH?: typeof fetch }).__ROBLOX_FETCH ?? fetch) as typeof fetch;
}

function asUser(row: unknown): RobloxUser | null {
  const r = row as { id?: unknown; name?: unknown; displayName?: unknown } | null;
  const id = robloxUserId(r?.id);
  if (!id || typeof r?.name !== "string") return null;
  return { id, name: r.name.slice(0, 40), displayName: String(r.displayName ?? r.name).slice(0, 40) };
}

/** Public Users API (no key): POST https://users.roblox.com/v1/usernames/users. Also matches previous usernames.
 *  Roblox documents no rate limit for it; the live response carries x-ratelimit-limit 500 per 60 s. */
export async function lookupRobloxUsername(username: string): Promise<LookupResult> {
  try {
    const res = await fetcher()("https://users.roblox.com/v1/usernames/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ usernames: [username], excludeBannedUsers: true }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store"
    });
    if (res.status === 429) return { ok: false, reason: "limited" };
    if (!res.ok) return { ok: false, reason: "failed" };
    const body = (await res.json()) as { data?: unknown[] };
    return { ok: true, user: asUser(Array.isArray(body?.data) ? body.data[0] : null) };
  } catch (err) {
    console.error("roblox username lookup failed", err instanceof Error ? err.name : "error");
    return { ok: false, reason: "failed" };
  }
}

/** Public Users API by id: POST https://users.roblox.com/v1/users. */
export async function lookupRobloxUserId(id: string): Promise<LookupResult> {
  try {
    const res = await fetcher()("https://users.roblox.com/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ userIds: [Number(id)], excludeBannedUsers: true }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store"
    });
    if (res.status === 429) return { ok: false, reason: "limited" };
    if (!res.ok) return { ok: false, reason: "failed" };
    const body = (await res.json()) as { data?: unknown[] };
    const user = asUser(Array.isArray(body?.data) ? body.data[0] : null);
    return { ok: true, user: user && user.id === id ? user : null };
  } catch (err) {
    console.error("roblox user lookup failed", err instanceof Error ? err.name : "error");
    return { ok: false, reason: "failed" };
  }
}

type PushConfig = { key: string; universe: string; store: string };

function pushConfig(): PushConfig | null {
  const key = process.env.ROBLOX_OPEN_CLOUD_KEY ?? "";
  const universe = process.env.ROBLOX_UNIVERSE_ID ?? "";
  const store = process.env.ROBLOX_DATASTORE_NAME ?? "";
  if (!key || !/^[0-9]+$/.test(universe) || !store) return null;
  return { key, universe, store };
}

function entryUrl(c: PushConfig, userId: string, query = "") {
  return "https://apis.roblox.com/cloud/v2/universes/" + c.universe + "/data-stores/" + encodeURIComponent(c.store) +
    "/entries/" + userId + query;
}

/** "ok", "skipped" (keys not set) or "failed:<status>". Never throws. */
export async function pushRobloxPerks(userId: string): Promise<string> {
  const c = pushConfig();
  if (!c) {
    console.warn("roblox perks push skipped: Open Cloud settings missing");
    return "skipped";
  }
  try {
    const res = await fetcher()(entryUrl(c, userId, "?allowMissing=true"), {
      method: "PATCH",
      headers: { "x-api-key": c.key, "Content-Type": "application/json" },
      body: JSON.stringify({ value: { perks: [...ROBLOX_PERKS] } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store"
    });
    if (res.ok) return "ok";
    console.error("roblox perks push failed", res.status);
    return "failed:" + res.status;
  } catch (err) {
    console.error("roblox perks push failed", err instanceof Error ? err.name : "error");
    return "failed:network";
  }
}

/** Removes the game entry. A 404 (no entry) counts as done. "ok", "skipped" or "failed:<status>". Never throws. */
export async function removeRobloxPerks(userId: string): Promise<string> {
  const c = pushConfig();
  if (!c) {
    console.warn("roblox perks remove skipped: Open Cloud settings missing");
    return "skipped";
  }
  try {
    const res = await fetcher()(entryUrl(c, userId), {
      method: "DELETE",
      headers: { "x-api-key": c.key },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store"
    });
    if (res.ok || res.status === 404) return "ok";
    console.error("roblox perks remove failed", res.status);
    return "failed:" + res.status;
  } catch (err) {
    console.error("roblox perks remove failed", err instanceof Error ? err.name : "error");
    return "failed:network";
  }
}

/**
 * Before a kid (or a whole family) is deleted: remove the game entries of the linked Roblox accounts while the link
 * rows still exist (the delete then cascades them away). Does nothing when the flag is off. Never throws: a failure
 * is logged and the delete goes on.
 */
export async function removeRobloxPerksBefore(target: { childId: string } | { householdId: string }): Promise<void> {
  if (!robloxPerksEnabled()) return;
  try {
    const db = sql();
    const rows = ("childId" in target
      ? await db`SELECT roblox_user_id::text AS id FROM kid_roblox_links WHERE child_id = ${target.childId}::uuid`
      : await db`
          SELECT l.roblox_user_id::text AS id FROM kid_roblox_links l JOIN children c ON c.id = l.child_id
          WHERE c.household_id = ${target.householdId}::uuid
        `) as { id: string }[];
    for (const r of rows) await removeRobloxPerks(r.id);
  } catch (err) {
    console.error("roblox perks cleanup before delete failed", err instanceof Error ? err.message : err);
  }
}
