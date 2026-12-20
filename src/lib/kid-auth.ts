import { createHash, createHmac, timingSafeEqual } from "crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { isUuid } from "./ids";
import { auth } from "@clerk/nextjs/server";
import { sql } from "./db";
import { kidSignInUrl } from "./kid-path";

const COOKIE = "kid_session";
const MAX_AGE = 60 * 60 * 24 * 30;
const DEMO_SECRET = "litloot-kid-pin-demo";

function secret() {
  const value = process.env.KID_AUTH_SECRET;
  if (process.env.NODE_ENV === "production") {
    if (!value || value === DEMO_SECRET) {
      throw new Error("KID_AUTH_SECRET must be set to a unique value in production");
    }
    return value;
  }
  return value || DEMO_SECRET;
}

export function hashPin(pin: string) {
  return createHash("sha256").update(`${secret()}:${pin}`).digest("hex");
}

export function pinsMatch(pin: string, hash: string) {
  const next = hashPin(pin);
  const a = Buffer.from(next);
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

function sign(payload: string) {
  return createHmac("sha256", secret()).update(payload).digest("hex");
}

/** P264: the proof on an offline-reading grant (see offline-credit.ts). Same server secret, its own prefix. */
export function offlineGrantMac(payload: string) {
  return sign(`offline-grant:${payload}`);
}

/** P145: the cookie's proof covers the kid, the day it was made and the kid's current PIN hash. */
function cookieMac(childId: string, issuedAt: number, pinHash: string) {
  return sign(`v2:${childId}:${issuedAt}:${pinHash}`);
}

/**
 * P145: a session now (a) ends 30 days after it was made, checked on the server and not only by the
 * browser, and (b) ends the moment the kid's PIN changes (forgot-PIN reset, parent sets a new PIN,
 * PIN removed). Before this a kid cookie stayed good for ever and a PIN change did not sign anyone out.
 * Cookies made before P145 have no date and are no longer accepted: those kids sign in once more.
 */
export async function setKidSession(childId: string, verifiedPinHash?: string) {
  // P572: a caller that just checked (or just saved) the PIN passes that exact pin_hash, so the cookie is signed
  // with it. Before, this re-read children.pin_hash, and a sign-in with the old PIN racing a PIN change could get a
  // cookie signed with the NEW hash, which stayed valid after the change. Now such a cookie is signed with the old
  // hash and is refused on the next check.
  let pinHash: string | null | undefined = verifiedPinHash;
  if (pinHash === undefined) {
    const rows = await sql()`SELECT pin_hash FROM children WHERE id = ${childId}::uuid LIMIT 1`;
    pinHash = (rows[0] as { pin_hash?: string | null } | undefined)?.pin_hash;
  }
  if (!pinHash) return; // no PIN, no session
  const issuedAt = Math.floor(Date.now() / 1000);
  const store = await cookies();
  store.set(COOKIE, `${childId}.${issuedAt}.${cookieMac(childId, issuedAt, pinHash)}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE
  });
}

export async function clearKidSession() {
  const store = await cookies();
  store.set(COOKIE, "", { path: "/", maxAge: 0 });
}

const verifyKidCookie = cache(async (raw: string): Promise<string | null> => {
  const parts = raw.split(".");
  if (parts.length !== 3) return null;
  const [childId, issuedRaw, mac] = parts;
  if (!isUuid(childId) || !/^\d{9,11}$/.test(issuedRaw) || !/^[0-9a-f]{64}$/.test(mac)) return null;
  const issuedAt = Number(issuedRaw);
  const now = Math.floor(Date.now() / 1000);
  if (issuedAt > now + 300 || now - issuedAt > MAX_AGE) return null;
  let pinHash: string | null | undefined;
  try {
    const rows = await sql()`SELECT pin_hash FROM children WHERE id = ${childId}::uuid LIMIT 1`;
    pinHash = (rows[0] as { pin_hash?: string | null } | undefined)?.pin_hash;
  } catch {
    return null;
  }
  if (!pinHash) return null;
  const a = Buffer.from(mac);
  const b = Buffer.from(cookieMac(childId, issuedAt, pinHash));
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  return childId;
});

export async function readKidSession() {
  const store = await cookies();
  const raw = store.get(COOKIE)?.value ?? "";
  if (!raw) return null;
  return verifyKidCookie(raw);
}

/** P262: when the current kid session ends (ms since 1970), or null with no valid kid session. The service worker uses it
 *  as the last moment offline reading is allowed for this kid. */
export async function readKidSessionUntil() {
  if (!(await readKidSession())) return null;
  const store = await cookies();
  const issuedAt = Number((store.get(COOKIE)?.value ?? "").split(".")[1]);
  return Number.isFinite(issuedAt) ? (issuedAt + MAX_AGE) * 1000 : null;
}

/** Parent (Clerk) who owns the kid, or a matching kid session. */
export async function assertKidAccess(childId: string) {
  if (!isUuid(childId)) notFound();
  const sessionId = await readKidSession();
  if (sessionId === childId) {
    const db = sql();
    const rows = await db`SELECT 1 FROM children WHERE id = ${childId}::uuid LIMIT 1`;
    if (!rows[0]) redirect("/kid/sign-in/clear");
    return;
  }

  const { userId } = await auth();
  if (userId) {
    const db = sql();
    const rows = await db`
      SELECT 1
      FROM children c
      JOIN households h ON h.id = c.household_id
      JOIN users u ON u.id = h.parent_user_id
      WHERE c.id = ${childId}::uuid AND u.clerk_user_id = ${userId}
      LIMIT 1
    `;
    if (rows[0]) return;
  }

  // P316: middleware tells us which book page was asked for (only /kid/<id>/book/<slug>), so sign-in can return there.
  let requested = "";
  try {
    requested = (await headers()).get("x-lit-kid-path") ?? "";
  } catch {
    requested = "";
  }
  redirect(kidSignInUrl(childId, requested));
}
