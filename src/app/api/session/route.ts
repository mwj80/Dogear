import { createHash } from "crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { readKidSession, readKidSessionUntil } from "@/lib/kid-auth";

/** P262: how long a parent's stored books may be read with no connection after the last online check. */
const PARENT_OFFLINE_MS = 3 * 24 * 60 * 60 * 1000;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * P262: who is signed in on this browser, for the service worker (public/sw.js) only. It answers about the
 * caller's own cookies, so it tells no one anything about anyone else:
 *  - kid: the signed-in kid's id (or null) and kidUntil, the end of that kid session (ms since 1970);
 *  - parent: a short one-way label for the signed-in parent (or null), not the account id, and parentUntil.
 * The service worker serves a stored book only for the person named here, and removes the rest.
 * If the server cannot tell (database or sign-in service error) it answers 503, which the worker treats like
 * "offline", never like "signed out", so a brief outage can't erase anyone's downloaded books.
 */
export async function GET() {
  try {
    const kid = await readKidSession();
    if (!kid) {
      // readKidSession answers null both for an ended session and for a database error. With a kid cookie present,
      // ask the database once more here: if that fails the answer is 503, so an outage can't look like a sign-out.
      const id = ((await cookies()).get("kid_session")?.value ?? "").split(".")[0];
      if (isUuid(id)) await sql()`SELECT 1 FROM children WHERE id = ${id}::uuid LIMIT 1`;
    }
    const kidUntil = kid ? await readKidSessionUntil() : null;
    const { userId } = await auth();
    const parent = userId ? createHash("sha256").update(`litloot-sw:${userId}`).digest("hex").slice(0, 16) : null;
    return NextResponse.json(
      { kid: kid ?? null, kidUntil, parent, parentUntil: parent ? Date.now() + PARENT_OFFLINE_MS : null },
      { headers: NO_STORE }
    );
  } catch (err) {
    console.error("session check failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}
