import { NextResponse } from "next/server";
import { assertKidAccess } from "@/lib/kid-auth";
import { saveProgressCore } from "@/lib/progress";
import { safeCfi } from "@/lib/reader-position";
import { allowProgressSave } from "@/lib/progress-limit";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  let body: {
    childId?: string;
    bookId?: string;
    maxLocation?: number;
    totalLocations?: number;
    currentCfi?: string;
  };
  try {
    body = await request.json();
  } catch {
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

  const unlocked = await saveProgressCore({
    childId,
    bookId,
    maxLocation: Number(body.maxLocation ?? 0),
    totalLocations: Number(body.totalLocations ?? 0),
    currentCfi: safeCfi(body.currentCfi)
  });
  return NextResponse.json({ ok: true, unlocked });
}
