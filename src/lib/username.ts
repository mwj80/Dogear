/**
 * P136: one set of username rules for every kid (teens who sign up on their own and kids a parent adds).
 * 3-20 characters: letters, numbers, underscore; stored lower-case, unique case-insensitively
 * (children_username_lower_unique). Reserved words, a short rude-word list and the kid's own name
 * (ignoring underscores, spaces and punctuation) are refused: usernames are seen by others.
 * P348: the rude-word check lives in name-filter.ts and also covers kids' display names. It runs only on create and edit.
 */
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const RESERVED_USERNAMES = new Set(["admin", "administrator", "litloot", "support", "moderator", "teacher", "parent", "root", "staff"]);

import { sql } from "./db";
import { claimAttempts, clientIp } from "./rate-limit";
import { clip, oneLine } from "./form-text";
import { hasBlockedWord, isReservedName } from "./name-filter";

export type UsernameProblem = "missing" | "uformat" | "ublocked" | "urealname";
export { NAME_BLOCKED_MESSAGE, displayNameProblem } from "./name-filter";

export function normalizeUsername(raw: string) {
  // P314: control characters (a NUL makes Postgres refuse the text) are dropped before any lookup or check.
  return oneLine(raw).toLowerCase();
}

export function usernameProblem(raw: string, displayName = ""): UsernameProblem | null {
  const u = normalizeUsername(raw);
  if (!u) return "missing";
  if (!USERNAME_RE.test(u)) return "uformat";
  // P348: word-aware rude-word check (see name-filter.ts): sh1t and f_u_c_k are refused, grape and class are not.
  if (isReservedName(u, RESERVED_USERNAMES) || hasBlockedWord(u)) return "ublocked";
  const plainName = displayName.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (plainName && u.replace(/_/g, "") === plainName) return "urealname";
  return null;
}

export const USERNAME_MESSAGES: Record<UsernameProblem | "utaken", string> = {
  missing: "Pick a username.",
  uformat: "Usernames are 3-20 letters, numbers or _ (no spaces).",
  ublocked: "That username isn't allowed. Pick another.",
  urealname: "Don't use the kid's real name as a username. Make up a nickname, like bookfox_27.",
  utaken: "That username is taken. Pick another."
};

export function isUniqueViolation(e: unknown) {
  const code = (e as { code?: string } | null)?.code;
  return code === "23505" || /duplicate key|unique/i.test(e instanceof Error ? e.message : String(e));
}

/** P140: true when the name was another kid's username within the last 30 days (a changed-away name is
 *  held so nobody can take it at once). The kid it came from may take it back. */
export async function usernameHeld(db: ReturnType<typeof sql>, username: string, exceptChildId = "00000000-0000-0000-0000-000000000000") {
  const rows = await db`
    SELECT 1 FROM username_holds
    WHERE username = ${username} AND held_until > now() AND child_id <> ${exceptChildId}::uuid
    LIMIT 1
  `;
  return !!rows[0];
}


/** P146: how many username tries one account (and one network address) gets per hour. Every try that
 *  reaches the "is it taken?" check counts, whatever the answer, so a script can't walk through names
 *  to find which ones belong to kids (a try that works counts too: 30 an hour is plenty for a family). */
export const USERNAME_PROBES_PER_HOUR = 30;
export const USERNAME_PROBES_PER_IP_PER_HOUR = 200;
export const USERNAME_TRIES_MESSAGE = "Too many username tries. Wait an hour and try again.";

export async function claimUsernameProbe(who: string) {
  return claimAttempts([
    { key: `uprobe:${who}`, max: USERNAME_PROBES_PER_HOUR, windowSeconds: 3600 },
    { key: `uprobeip:${await clientIp()}`, max: USERNAME_PROBES_PER_IP_PER_HOUR, windowSeconds: 3600 }
  ]);
}

export const MAX_USERNAME_CHANGES = 3; // per kid per 30 days (parents and unlinked teens; admins may bypass)
export const USERNAME_HOLD_DAYS = 30;
export const USERNAME_REASON_MAX = 200;

export type UsernameChangeError = UsernameProblem | "utaken" | "notfound" | "none" | "same" | "limit" | "stale" | "noreason" | "tries";

export const USERNAME_CHANGE_MESSAGES: Record<UsernameChangeError, string> = {
  ...USERNAME_MESSAGES,
  notfound: "Kid not found",
  none: "This account has no username yet.",
  same: "That is already this account's username.",
  limit: "This username was already changed 3 times in the last 30 days. Try again later.",
  stale: "That username just changed. Reload the page and try again.",
  noreason: "Enter a short reason (at least 3 letters).",
  tries: USERNAME_TRIES_MESSAGE
};

export function normalizeReason(raw: string) {
  return clip(raw.trim(), USERNAME_REASON_MAX); // P402: never cut an emoji in half
}

export function reasonProblem(raw: string) {
  return normalizeReason(raw).length < 3 ? "noreason" as const : null;
}

/** P144: who last changed this username, from the username_changes row.
 *  Teens log changed_by as "kid:<id>". Admins always store a reason; parents and teens leave it null. */
export type UsernameChangeActor = "self" | "parent" | "admin";

export function usernameChangeActor(row: { changed_by: string; reason?: string | null }): UsernameChangeActor {
  if (row.changed_by.startsWith("kid:")) return "self";
  if (row.reason != null && String(row.reason).trim() !== "") return "admin";
  return "parent";
}

/** P144/P156: 14-day notice on the kid's own page. Self and admin have their own lead-in.
 *  P156: the follow-on line says "your PIN", not "your same PIN", so it stays true if the
 *  PIN was later reset or changed. */
export function usernameChangeNotice(row: { new_username: string; changed_by: string; reason?: string | null }): {
  actor: UsernameChangeActor;
  lead: string;
  username: string;
} {
  const actor = usernameChangeActor(row);
  const lead =
    actor === "self"
      ? "You changed your username."
      : actor === "admin"
        ? "LitLoot support changed your username."
        : "A parent changed your username.";
  return { actor, lead, username: row.new_username };
}

export type UsernameOwner = "household" | "unlinked" | "any";

/**
 * P140/P142/P143: move a username in one statement. It only fires if the username is still the one
 * the caller saw (and, unless skipLimit, fewer than 3 changes in 30 days). The unique index undoes
 * the whole statement if the new name is taken. The old name is held 30 days and the change is logged.
 * owner "household" = that family's kid; "unlinked" = no family yet; "any" = admin, any kid.
 */
export async function applyUsernameChange(input: UsernameChangeInput): Promise<UsernameChangeResult> {
  if (!input.probeBy) return applyUsernameChangeNow(input);
  // P146: parents and teens are limited in how many names they can try (admins pass no probeBy).
  const problem = usernameProblem(input.raw, input.displayName);
  if (problem) return { ok: false, error: problem };
  const probe = await claimUsernameProbe(input.probeBy);
  if (probe.over) return { ok: false, error: "tries" };
  return applyUsernameChangeNow(input);
}

type UsernameChangeResult = { ok: true; next: string; old: string } | { ok: false; error: UsernameChangeError };
type UsernameChangeInput = {
  db: ReturnType<typeof sql>;
  childId: string;
  raw: string;
  displayName: string;
  current: string;
  changedBy: string;
  owner: UsernameOwner;
  householdId?: string;
  skipLimit?: boolean;
  reason?: string | null;
  /** P146: who to count this try against ("user:<clerk id>" or "kid:<id>"); left out for admins. */
  probeBy?: string;
};

async function applyUsernameChangeNow(input: UsernameChangeInput): Promise<UsernameChangeResult> {
  const problem = usernameProblem(input.raw, input.displayName);
  if (problem) return { ok: false, error: problem };
  const next = normalizeUsername(input.raw);
  const current = input.current.toLowerCase();
  if (next === current) return { ok: false, error: "same" };
  const taken = await input.db`SELECT 1 FROM children WHERE lower(username) = ${next} LIMIT 1`;
  if (taken[0] || (await usernameHeld(input.db, next, input.childId))) return { ok: false, error: "utaken" };

  const hid = input.householdId ?? "00000000-0000-0000-0000-000000000000";
  const any = input.owner === "any";
  const unlinked = input.owner === "unlinked";
  const skip = !!input.skipLimit;
  const reason = input.reason ?? null;
  const limit = MAX_USERNAME_CHANGES;
  const days = USERNAME_HOLD_DAYS;

  let changed: Record<string, unknown>[];
  try {
    changed = await input.db`
      WITH upd AS (
        UPDATE children SET username = ${next}
        WHERE id = ${input.childId}::uuid
          AND lower(username) = ${current}
          AND (
            ${any}::boolean
            OR (${unlinked}::boolean AND household_id IS NULL)
            OR (NOT ${any}::boolean AND NOT ${unlinked}::boolean AND household_id = ${hid}::uuid)
          )
          AND (
            ${skip}::boolean
            OR (SELECT count(*) FROM username_changes
                WHERE child_id = ${input.childId}::uuid
                  AND created_at > now() - make_interval(days => ${days})) < ${limit}
          )
        RETURNING id
      ), hold AS (
        INSERT INTO username_holds (username, child_id, held_until)
        SELECT ${current}::text, id, now() + make_interval(days => ${days}) FROM upd
      ), logged AS (
        INSERT INTO username_changes (child_id, old_username, new_username, changed_by, reason)
        SELECT id, ${current}::text, ${next}::text, ${input.changedBy}::text, ${reason} FROM upd
      )
      SELECT id::text AS id FROM upd
    `;
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, error: "utaken" };
    throw e;
  }
  if (!changed[0]) {
    if (!skip) {
      const n = await input.db`
        SELECT count(*)::int AS n FROM username_changes
        WHERE child_id = ${input.childId}::uuid
          AND created_at > now() - make_interval(days => ${days})
      `;
      if (Number((n[0] as { n: number }).n) >= limit) return { ok: false, error: "limit" };
    }
    return { ok: false, error: "stale" };
  }
  return { ok: true, next, old: current };
}

/** P142: an admin ends a 30-day username hold early (atomic: only if still held). Logged with who and why. */
export async function releaseUsernameHold(input: {
  db: ReturnType<typeof sql>;
  holdId: string;
  releasedBy: string;
  reason: string;
}): Promise<{ ok: true; username: string } | { ok: false }> {
  const reason = normalizeReason(input.reason);
  const rows = await input.db`
    WITH rel AS (
      UPDATE username_holds
      SET held_until = now()
      WHERE id = ${input.holdId}::uuid AND held_until > now()
      RETURNING id, username, child_id
    ), logged AS (
      INSERT INTO username_hold_releases (hold_id, username, child_id, released_by, reason)
      SELECT id, username, child_id, ${input.releasedBy}::text, ${reason} FROM rel
    )
    SELECT username FROM rel
  `;
  const username = (rows[0] as { username?: string } | undefined)?.username;
  return username ? { ok: true, username } : { ok: false };
}
