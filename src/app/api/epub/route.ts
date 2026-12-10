import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { readKidSession } from "@/lib/kid-auth";
import { ensureSchema } from "@/lib/ensure-schema";
import { downloadGutenbergEpub } from "@/lib/book-locations";
import { allowOutbound } from "@/lib/outbound-limit";

const EPUB_URL =
  /^https:\/\/www\.gutenberg\.org\/cache\/epub\/\d+\/pg\d+\.epub$/;

// P262: private, no-store. The service worker keeps the offline copies (per signed-in owner); the browser's own HTTP cache
// must not keep a second copy that outlives the sign-in.
const MAX_STORE = 25 * 1024 * 1024;

export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get("url") ?? "";
  if (!EPUB_URL.test(url)) {
    return NextResponse.json({ error: "Invalid or disallowed URL" }, { status: 400 });
  }

  const { userId } = await auth();
  const kidId = await readKidSession();
  if (!userId && !kidId) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }

  try {
    await ensureSchema();
    const db = sql();
    const encoded = encodeURIComponent(url);
    const known = (await db`
      SELECT id::text AS id FROM books
      WHERE epub_path LIKE ${"%" + encoded + "%"}
         OR epub_path LIKE ${"%" + url + "%"}
    `) as { id: string }[];
    if (!known[0]) {
      return NextResponse.json({ error: "Book not in the library" }, { status: 403 });
    }
    // P239: the file goes only to someone who has the book: the signed-in kid (their shelf: family, class or
    // starter copies), a parent whose family has it (owned, on a kid's shelf, or already started), or a teacher
    // with the book assigned in one of their classes (preview). One file can belong to more than one book row.
    const ids = known.map((k) => k.id);
    let allowed = false;
    if (kidId) {
      const own = await db`
        SELECT 1 FROM kid_books WHERE child_id = ${kidId}::uuid AND book_id = ANY(${ids}::uuid[]) LIMIT 1
      `;
      allowed = !!own[0];
    }
    if (!allowed && userId) {
      const own = await db`
        SELECT 1 FROM users u
        WHERE u.clerk_user_id = ${userId}
          AND (
            EXISTS (SELECT 1 FROM households h JOIN family_books f ON f.household_id = h.id
                    WHERE h.parent_user_id = u.id AND f.book_id = ANY(${ids}::uuid[]))
            OR EXISTS (SELECT 1 FROM households h JOIN children c ON c.household_id = h.id
                       JOIN kid_books kb ON kb.child_id = c.id
                       WHERE h.parent_user_id = u.id AND kb.book_id = ANY(${ids}::uuid[]))
            OR EXISTS (SELECT 1 FROM households h JOIN parent_progress pp ON pp.household_id = h.id
                       WHERE h.parent_user_id = u.id AND pp.book_id = ANY(${ids}::uuid[]))
            OR EXISTS (SELECT 1 FROM classes cl JOIN assignments a ON a.class_id = cl.id
                       WHERE cl.teacher_user_id = u.id AND a.book_id = ANY(${ids}::uuid[]))
          )
        LIMIT 1
      `;
      allowed = !!own[0];
    }
    if (!allowed) {
      console.error("EPUB proxy: not in the requester's library", url, kidId ? "kid" : "parent");
      return NextResponse.json({ error: "Book not in your library" }, { status: 403 });
    }

    // P249: every file served counts against a generous per-account and per-address hourly limit (see
    // OUTBOUND_LIMITS.file). A limiter failure lets the request through, like the other outbound limits.
    if (!(await allowOutbound("file"))) {
      return NextResponse.json({ error: "Too many book downloads. Try again in a little while." }, { status: 429 });
    }

    // Serve a copy we already stored
    const stored = await db`
      SELECT content FROM book_files WHERE url = ${url} LIMIT 1
    `;
    const row = stored[0] as { content: Buffer | Uint8Array } | undefined;
    if (row?.content) {
      const bytes = row.content instanceof Buffer ? row.content : Buffer.from(row.content);
      return new NextResponse(bytes, {
        headers: {
          "Content-Type": "application/epub+zip",
          "Cache-Control": "private, no-store",
          "X-LitLoot-Source": "stored",
        },
      });
    }

    // P147: only a download LitLoot has to make from Project Gutenberg is counted (a stored copy is not).
    if (!(await allowOutbound("epub"))) {
      return NextResponse.json({ error: "Too many new books at once. Try again in a little while." }, { status: 429 });
    }
    // Fetch from Gutenberg, then the mirror once (also when Gutenberg sends no epub), then keep a copy
    const dl = await downloadGutenbergEpub(url);
    if (!dl.buffer) {
      if (dl.notEpub) {
        console.error("EPUB proxy: upstream did not send an epub", url, dl.contentType, dl.length);
        return NextResponse.json({ error: "Upstream did not send a book" }, { status: 502 });
      }
      return NextResponse.json(
        { error: `Upstream returned ${dl.status ?? 502}` },
        { status: 502 }
      );
    }
    // Only a real EPUB is stored or served (checked in downloadGutenbergEpub).
    const buffer = dl.buffer;
    if (buffer.length <= MAX_STORE) {
      try {
        await db`
          INSERT INTO book_files (url, content, size_bytes)
          VALUES (${url}, ${buffer}, ${buffer.length})
          ON CONFLICT (url) DO NOTHING
        `;
      } catch (e) {
        console.error("store epub failed", e);
      }
    }
    return new NextResponse(buffer, {
      headers: {
        "Content-Type": "application/epub+zip",
        "Cache-Control": "private, no-store",
        "X-LitLoot-Source": "upstream",
      },
    });
  } catch (err) {
    console.error("EPUB proxy error:", err);
    return NextResponse.json({ error: "Proxy error" }, { status: 500 });
  }
}
