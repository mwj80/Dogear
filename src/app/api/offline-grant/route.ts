import { NextResponse } from "next/server";
import { readKidSession } from "@/lib/kid-auth";
import { claimAttempts } from "@/lib/rate-limit";
import { issueOfflineGrant } from "@/lib/offline-credit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_STORE = { "Cache-Control": "no-store" };

/**
 * P264: the service worker asks for an offline-reading grant when the signed-in kid opens one of their own books
 * online (see offline-credit.ts). Only the kid's own session gets one (a parent viewing a kid's book does not).
 * Answers { grant, expiresAt, offlineCredit: true }, or { grant: null, offlineCredit: false } when the parent turned
 * offline credit off.
 */
export async function POST(request: Request) {
  let body: { childId?: string; bookId?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400, headers: NO_STORE });
  }
  // P313: a body of JSON `null` (or any non-object) parsed fine but then crashed below with a 500; refuse it as bad input.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false }, { status: 400, headers: NO_STORE });
  }
  const childId = String(body.childId ?? "").toLowerCase();
  const bookId = String(body.bookId ?? "").toLowerCase();
  if (!UUID.test(childId) || !UUID.test(bookId)) return NextResponse.json({ ok: false }, { status: 400, headers: NO_STORE });
  if ((await readKidSession()) !== childId) return NextResponse.json({ ok: false }, { status: 401, headers: NO_STORE });
  try {
    const claim = await claimAttempts([{ key: `offline-grant:${childId}`, max: 120, windowSeconds: 600 }]);
    if (claim.over) return NextResponse.json({ ok: false, limited: true }, { status: 429, headers: NO_STORE });
  } catch {
    // limiter unavailable: issuing is harmless (at most 3 open grants per kid), so go on
  }
  const r = await issueOfflineGrant(childId, bookId);
  if (r.ok) return NextResponse.json({ ok: true, grant: r.grant, expiresAt: r.expiresAt, offlineCredit: true }, { headers: NO_STORE });
  if (r.reason === "off") return NextResponse.json({ ok: true, grant: null, offlineCredit: false }, { headers: NO_STORE });
  if (r.reason === "not_owned") return NextResponse.json({ ok: false }, { status: 403, headers: NO_STORE });
  return NextResponse.json({ ok: false }, { status: 503, headers: NO_STORE });
}
