/**
 * P136: one set of username rules for every kid (teens who sign up on their own and kids a parent adds).
 * 3-20 characters: letters, numbers, underscore; stored lower-case, unique case-insensitively
 * (children_username_lower_unique). Reserved words, a short rude-word list and the kid's own name
 * (ignoring underscores, spaces and punctuation) are refused: usernames are seen by others.
 */
export const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const RESERVED_USERNAMES = new Set(["admin", "administrator", "litloot", "support", "moderator", "teacher", "parent", "root", "staff"]);
const BLOCKED_USERNAME_PARTS = ["fuck", "shit", "bitch", "cunt", "nigg", "fag", "porn", "sex", "dick", "cock", "pussy", "slut", "whore", "rape", "nazi", "penis", "vagina", "anal", "cum"];

import { sql } from "./db";

export type UsernameProblem = "missing" | "uformat" | "ublocked" | "urealname";

export function normalizeUsername(raw: string) {
  return raw.trim().toLowerCase();
}

export function usernameProblem(raw: string, displayName = ""): UsernameProblem | null {
  const u = normalizeUsername(raw);
  if (!u) return "missing";
  if (!USERNAME_RE.test(u)) return "uformat";
  if (RESERVED_USERNAMES.has(u) || BLOCKED_USERNAME_PARTS.some((w) => u.includes(w))) return "ublocked";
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
