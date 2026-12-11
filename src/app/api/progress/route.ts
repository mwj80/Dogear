import { NextResponse } from "next/server";
import { assertKidAccess } from "@/lib/kid-auth";
import { saveProgressCore } from "@/lib/progress";
import { safeCfi } from "@/lib/reader-position";
import { allowProgressSave } from "@/lib/progress-limit";
import { redeemOfflineCredit } from "@/lib/offline-credit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  let body: {
    childId?: string;
    bookId?: string;
    maxLocation?: number;
    totalLocations?: number;
    currentCfi?: string;
    grant?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  // P313: a body of JSON `null` (or any non-object) parsed fine but then crashed below with a 500; refuse it as bad input.
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  const childId = String(body.childId ?? "");
  const bookId = String(body.bookId ?? "");
  if (!UUID.test(childId) || !UUID.test(bookId)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  try {
    await assertKidAccess(childId);
  } catch {
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  // P251: per-kid cap on save requests (see progress-limit.ts); this route only gets the reader's close beacon.
  if (!(await allowProgressSave(childId))) {
    return NextResponse.json({ ok: false, limited: true }, { status: 429 });
  }

  // P264: a save made offline, sent by the service worker with its offline grant. A grant that may not pay is refused
  // (nothing changed) and the save is then handled below exactly as before.
  if (typeof body.grant === "string" && body.grant) {
    const offline = await redeemOfflineCredit({
      childId,
      bookId,
      maxLocation: Number(body.maxLocation ?? 0),
      totalLocations: Number(body.totalLocations ?? 0),
      currentCfi: safeCfi(body.currentCfi),
      grant: body.grant
    });
    if (offline.ok) return NextResponse.json({ ok: true, offline: true, credited: offline.credited, unlocked: offline.unlocked });
    // The same grant sent again (a replay, or a retry after a lost answer): it already paid, so this pays nothing.
    if (offline.reason === "used") return NextResponse.json({ ok: true, offline: true, credited: 0, unlocked: [] });
  }

  const unlocked = await saveProgressCore({
    childId,
    bookId,
    maxLocation: Number(body.maxLocation ?? 0),
    totalLocations: Number(body.totalLocations ?? 0),
    currentCfi: safeCfi(body.currentCfi)
  });
  return NextResponse.json({ ok: true, unlocked });
}
