import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { readKidSession } from "@/lib/kid-auth";
import { ensureSchema } from "@/lib/ensure-schema";
import { downloadGutenbergEpub } from "@/lib/book-locations";
import { allowOutbound } from "@/lib/outbound-limit";

const EPUB_URL =
  /^https:\/\/www\.gutenberg\.org\/cache\/epub\/\d+\/pg\d+\.epub$/;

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
    const known = await db`
      SELECT 1 FROM books
      WHERE epub_path LIKE ${"%" + encoded + "%"}
         OR epub_path LIKE ${"%" + url + "%"}
      LIMIT 1
    `;
    if (!known[0]) {
      return NextResponse.json({ error: "Book not in the library" }, { status: 403 });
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
          "Cache-Control": "private, max-age=604800",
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
        "Cache-Control": "private, max-age=604800",
        "X-LitLoot-Source": "upstream",
      },
    });
  } catch (err) {
    console.error("EPUB proxy error:", err);
    return NextResponse.json({ error: "Proxy error" }, { status: 500 });
  }
}
