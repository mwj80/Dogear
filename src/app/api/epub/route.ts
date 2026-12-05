import { NextRequest, NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { sql } from "@/lib/db";
import { readKidSession } from "@/lib/kid-auth";
import { ensureSchema } from "@/lib/ensure-schema";
import { isEpubBytes } from "@/lib/book-locations";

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

    // Fetch from Gutenberg, then the mirror once, then keep a copy
    const headers = {
      "User-Agent": "Mozilla/5.0 (compatible; LitLoot/1.0; +https://litloot.us)",
      Accept: "application/epub+zip, application/octet-stream, */*",
    };
    let res: Response | null = null;
    try {
      res = await fetch(url, { headers, redirect: "follow", signal: AbortSignal.timeout(10_000) });
    } catch {
      res = null;
    }
    if (!res || !res.ok) {
      const mirror = url.replace("https://www.gutenberg.org", "https://gutenberg.pglaf.org");
      try {
        const alt = await fetch(mirror, { headers, redirect: "follow", signal: AbortSignal.timeout(10_000) });
        if (alt.ok) res = alt;
      } catch {
        // keep the first failure
      }
    }
    if (!res || !res.ok) {
      return NextResponse.json(
        { error: `Upstream returned ${res?.status ?? 502}` },
        { status: 502 }
      );
    }
    const buffer = Buffer.from(await res.arrayBuffer());
    // Only a real EPUB is stored or served. An HTML error or maintenance page sent with 200
    // would otherwise be saved in book_files and served as the book from then on.
    if (!isEpubBytes(buffer, res.headers.get("content-type"))) {
      console.error("EPUB proxy: upstream did not send an epub", url, res.headers.get("content-type"), buffer.length);
      return NextResponse.json({ error: "Upstream did not send a book" }, { status: 502 });
    }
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
