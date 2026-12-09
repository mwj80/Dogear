import path from "node:path";
import fs from "node:fs/promises";
import JSZip from "jszip";
import { sql } from "./db";

/** Must match book.locations.generate(1600) in reader.tsx. Do not use books.chars_per_page. */
export const CHARS_PER_LOCATION = 1600;

const MAX_STORE = 25 * 1024 * 1024;

/** True only for a real EPUB download: a zip (starts "PK" 3 4), at least 1 KB, not sent as text or HTML.
 *  An HTML error or maintenance page answered with 200 must never be counted, stored or served. */
export function isEpubBytes(buffer: Buffer, contentType?: string | null): boolean {
  if (contentType && /^\s*text\//i.test(contentType)) return false;
  return (
    buffer.length >= 1024 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

const EPUB_URL =
  /^https:\/\/www\.gutenberg\.org\/cache\/epub\/\d+\/pg\d+\.epub$/;

const AMP = String.fromCharCode(38);

function decodeEntity(code: number): string | null {
  if (!Number.isFinite(code) || code < 1 || code > 1114111) return null;
  if (code >= 55296 && code <= 57343) return null;
  return String.fromCodePoint(code);
}

function decodeEntities(input: string): string {
  let text = input;
  text = text.split(AMP + "nbsp;").join(" ");
  text = text.split(AMP + "lt;").join("<");
  text = text.split(AMP + "gt;").join(">");
  text = text.split(AMP + "quot;").join('"');
  text = text.split(AMP + "apos;").join("'");
  text = text.replace(new RegExp(AMP + "#(\\d+);", "g"), (m, digits) => {
    const decoded = decodeEntity(Number(digits));
    return decoded ?? m;
  });
  text = text.replace(new RegExp(AMP + "#[xX]([0-9a-fA-F]+);", "g"), (m, hex) => {
    const decoded = decodeEntity(parseInt(hex, 16));
    return decoded ?? m;
  });
  text = text.split(AMP + "amp;").join(AMP);
  return text;
}

/** The text nodes of one content file, the way epub.js walks them: only the body, one node per
 *  stretch of text between tags, entities decoded, whitespace kept as written, and nodes that are
 *  only whitespace left out. epub.js counts these characters per file, so this does too. */
function textNodes(html: string): string[] {
  const bodyAt = html.search(/<body\b/i);
  const body = (bodyAt >= 0 ? html.slice(bodyAt) : html)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "");
  return body
    .split(/<[^>]+>/)
    .map(decodeEntities)
    .filter((t) => t.trim().length > 0);
}

const NODE_BREAK = String.fromCharCode(0);

/** Locations in one content file: its text characters, without the Project Gutenberg license
 *  header and footer (everything up to the "*** START OF THE PROJECT GUTENBERG ... ***" line and
 *  from "*** END OF THE PROJECT GUTENBERG" on, which the reader removes too), divided by 1600
 *  and rounded up. epub.js rounds up once per file, so the book's count is the sum over files. */
function countFileLocations(html: string): number {
  const text = textNodes(html).join(NODE_BREAK);
  let from = 0;
  const start = text.match(/\*\*\*\s*START OF TH(E|IS) PROJECT GUTENBERG[^*]*\*\*\*/i);
  if (start && start.index !== undefined) from = start.index + start[0].length;
  let to = text.length;
  const end = text.slice(from).search(/\*\*\*\s*END OF TH(E|IS) PROJECT GUTENBERG/i);
  if (end >= 0) to = from + end;
  const kept = text.slice(from, to);
  const chars = kept.length - kept.split(NODE_BREAK).length + 1;
  return chars > 0 ? Math.ceil(chars / CHARS_PER_LOCATION) : 0;
}

/** A percent-encoded manifest href, decoded. A bare % that is not valid encoding (a file really
 *  named "ch%1.xhtml") makes decodeURIComponent throw; the href is then kept as written, so one odd
 *  file name cannot make the whole count fail. A valid encoding decodes exactly as before. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Only a file whose name contains nav, toc or contents can be a table-of-contents page, and it is
 *  left out only when it really is one: the EPUB 3 manifest item marked properties="nav", or a file
 *  whose whole name (folder and extension left out) is nav, navigation, toc, contents or
 *  table-of-contents, with an optional number. A chapter whose name merely contains those letters
 *  ("chapter-contents-of-nature", "nav-notes", "toc-and-index") or sits in a folder with such a
 *  name is real text and is counted. No file is left out that the old name test did not leave out. */
function isContentHtml(name: string, navHrefs?: Set<string>): boolean {
  const lower = name.toLowerCase();
  if (!/\.(html|xhtml|htm)$/.test(lower)) return false;
  if (!/nav|toc|contents/.test(lower)) return true;
  if (navHrefs?.has(name)) return false;
  const stem = lower.slice(lower.lastIndexOf("/") + 1).replace(/\.(html|xhtml|htm)$/, "");
  return !/^(nav|navigation|toc|contents|table[-_ ]?of[-_ ]?contents)\d*$/.test(stem);
}

/** A real book is far below these limits: the largest test book (the complete Shakespeare) holds
 *  7.4 MB unpacked and its biggest page file is 0.1 MB. A tiny download that unpacks to hundreds of
 *  MB (a zip bomb) needed 3.8 GB of memory to count, so such a file is refused. The sizes come from
 *  the zip directory, so nothing is unpacked to check them. reader.tsx uses the same limits. */
const MAX_EPUB_UNPACKED_BYTES = 100 * 1024 * 1024;
const MAX_EPUB_TEXT_FILE_BYTES = 10 * 1024 * 1024;

function epubTooLarge(zip: JSZip): boolean {
  let total = 0;
  for (const [name, entry] of Object.entries(zip.files)) {
    const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    total += size;
    if (size > MAX_EPUB_TEXT_FILE_BYTES && /\.(x?html?)$/i.test(name)) return true;
  }
  return total > MAX_EPUB_UNPACKED_BYTES;
}

/** Unzip an EPUB and count 1600-char locations per content file, summed, like epub.js. Within a
 *  few locations of epub.js (the reader adds one title page).
 *  Returns null when the text cannot be read (empty spine match, no content files). */
export async function countLocationsFromEpub(buffer: Buffer): Promise<number | null> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    return null;
  }
  if (epubTooLarge(zip)) {
    console.error("book-locations refused an epub that unpacks too large", buffer.length);
    return null;
  }
  const opf = Object.keys(zip.files).find((n) => n.toLowerCase().endsWith(".opf"));
  const ordered: string[] = [];
  const navHrefs = new Set<string>();

  if (opf) {
    const opfText = await zip.file(opf)?.async("string");
    if (opfText) {
      const opfDir = opf.includes("/") ? opf.slice(0, opf.lastIndexOf("/") + 1) : "";
      const idToHref = new Map<string, string>();
      const itemRe = /<item\b[^>]*\bid=["']([^"']+)["'][^>]*\bhref=["']([^"']+)["'][^>]*>/gi;
      const itemRe2 = /<item\b[^>]*\bhref=["']([^"']+)["'][^>]*\bid=["']([^"']+)["'][^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = itemRe.exec(opfText))) idToHref.set(m[1], m[2]);
      while ((m = itemRe2.exec(opfText))) idToHref.set(m[2], m[1]);
      // The EPUB 3 navigation document is the manifest item marked properties="nav".
      const anyItemRe = /<item\b[^>]*>/gi;
      while ((m = anyItemRe.exec(opfText))) {
        const props = m[0].match(/\bproperties=["']([^"']*)["']/i)?.[1] ?? "";
        const href = m[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
        if (href && /(^|\s)nav(\s|$)/i.test(props)) navHrefs.add(safeDecode(opfDir + href));
      }
      const spineRe = /<itemref\b[^>]*\bidref=["']([^"']+)["'][^>]*>/gi;
      while ((m = spineRe.exec(opfText))) {
        const href = idToHref.get(m[1]);
        if (href) ordered.push(safeDecode(opfDir + href));
      }
    }
  }

  const fallback = Object.keys(zip.files).filter((n) => isContentHtml(n, navHrefs));
  let names = ordered.length
    ? ordered.filter((n) => zip.file(n) && isContentHtml(n, navHrefs))
    : fallback;
  // Spine hrefs that miss every zip entry must not produce a count of 1.
  if (names.length === 0) names = fallback;

  let locations = 0;
  for (const name of names) {
    const file = zip.file(name);
    if (!file) continue;
    try {
      const text = await file.async("string");
      locations += countFileLocations(text);
    } catch {
      // skip unreadable entry
    }
  }
  if (locations === 0 && names !== fallback) {
    for (const name of fallback) {
      const file = zip.file(name);
      if (!file) continue;
      try {
        const text = await file.async("string");
        locations += countFileLocations(text);
      } catch {
        // skip
      }
    }
  }

  if (locations <= 0) return null;
  return locations;
}

/** What came back from a Gutenberg EPUB download (see downloadGutenbergEpub). */
export type EpubDownload = {
  buffer: Buffer<ArrayBuffer> | null;
  /** HTTP status when www.gutenberg.org answered with an error; null for a timeout or network error. */
  status: number | null;
  /** www.gutenberg.org answered 200 with something that is not an EPUB (for example an HTML page). */
  notEpub: boolean;
  contentType: string | null;
  length: number;
};

/** Download an allow-listed Gutenberg EPUB URL. www.gutenberg.org is tried first (10 s, body included).
 *  When it fails, times out, stops sending, or sends something that is not an EPUB, the same path is
 *  tried once on gutenberg.pglaf.org (10 s). That mirror serves the same file byte for byte. The
 *  mirror URL is built from the checked URL only, so no other host can be reached. A first-host
 *  success makes exactly one request. The failure details returned are the first host's. */
export async function downloadGutenbergEpub(url: string): Promise<EpubDownload> {
  const headers = {
    "User-Agent": "Mozilla/5.0 (compatible; LitLoot/1.0; +https://litloot.us)",
    Accept: "application/epub+zip, application/octet-stream, */*",
  };
  const mirror = url.replace("https://www.gutenberg.org", "https://gutenberg.pglaf.org");
  const out: EpubDownload = { buffer: null, status: null, notEpub: false, contentType: null, length: 0 };
  const targets = mirror === url ? [url] : [url, mirror];
  for (let i = 0; i < targets.length; i++) {
    try {
      const res = await fetch(targets[i], { headers, redirect: "follow", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) {
        if (i === 0) out.status = res.status;
        continue;
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      // An HTML error or maintenance page sent with 200 must never be counted, stored or served.
      if (!isEpubBytes(buffer, res.headers.get("content-type"))) {
        if (i === 0) {
          out.notEpub = true;
          out.contentType = res.headers.get("content-type");
          out.length = buffer.length;
        }
        continue;
      }
      out.buffer = buffer;
      return out;
    } catch {
      // timeout, network error, or a body that stopped: try the next host
    }
  }
  return out;
}

async function loadEpubBytes(epubPath: string): Promise<Buffer | null> {
  const pathStr = String(epubPath || "");

  if (pathStr.startsWith("/books/")) {
    try {
      const full = path.join(process.cwd(), "public", pathStr);
      return await fs.readFile(full);
    } catch (err) {
      console.error("book-locations disk read failed", pathStr, err instanceof Error ? err.message : err);
      return null;
    }
  }

  let url = "";
  if (pathStr.startsWith("/api/epub?url=")) {
    try {
      url = decodeURIComponent(pathStr.replace("/api/epub?url=", ""));
    } catch {
      return null;
    }
  } else if (pathStr.startsWith("https://www.gutenberg.org/") || pathStr.startsWith("https://gutenberg.pglaf.org/")) {
    url = pathStr;
  } else {
    return null;
  }

  if (!EPUB_URL.test(url)) return null;

  const db = sql();
  const stored = await db`SELECT content FROM book_files WHERE url = ${url} LIMIT 1`;
  const row = stored[0] as { content: Buffer | Uint8Array } | undefined;
  if (row?.content) {
    return row.content instanceof Buffer ? row.content : Buffer.from(row.content);
  }

  const dl = await downloadGutenbergEpub(url);
  const buffer = dl.buffer;
  if (!buffer) {
    if (dl.notEpub) console.error("book-locations not an epub", url, dl.contentType, dl.length);
    else console.error("book-locations fetch failed", url, dl.status);
    return null;
  }
  if (buffer.length <= MAX_STORE) {
    try {
      await db`
        INSERT INTO book_files (url, content, size_bytes)
        VALUES (${url}, ${buffer}, ${buffer.length})
        ON CONFLICT (url) DO NOTHING
      `;
    } catch (e) {
      console.error("book-locations store failed", e);
    }
  }
  return buffer.length ? buffer : null;
}

/** After a failed download or count, the time (ms) before the same book is tried again. */
// P230: one hour (was 10 minutes, and only in this server instance's memory).
const COUNT_RETRY_MS = 60 * 60 * 1000;
/** bookId -> time after which a count may be tried again (this server instance only). */
const countRetryAt = new Map<string, number>();

/** Return the cached server location count, or count and store it once. */
/** P230: a failed download or count is also remembered for an hour in the database (the existing
 *  kid_sign_in_attempts table, key "locfail:<book id>"), so other server instances do not each download the
 *  book again on every progress save. If this check itself fails, the code goes on exactly as before. */
async function failedRecently(bookId: string): Promise<boolean> {
  try {
    const rows = await sql()`
      SELECT 1 FROM kid_sign_in_attempts
      WHERE key = ${`locfail:${bookId}`} AND created_at > now() - interval '1 hour'
      LIMIT 1
    `;
    return rows.length > 0;
  } catch {
    return false;
  }
}

async function markFailed(bookId: string): Promise<void> {
  try {
    await sql()`INSERT INTO kid_sign_in_attempts (key) VALUES (${`locfail:${bookId}`})`;
  } catch {
    // the in-memory note above still applies
  }
}

export async function ensureBookLocationCount(bookId: string): Promise<number | null> {
  const db = sql();
  try {
    const rows = await db`
      SELECT location_count, epub_path
      FROM books WHERE id = ${bookId}::uuid LIMIT 1
    `;
    const row = rows[0] as { location_count?: number | null; epub_path?: string } | undefined;
    if (!row) return null;
    const cached = Number(row.location_count);
    if (Number.isFinite(cached) && cached > 0) return Math.floor(cached);

    // This runs inside the kid's progress save. When the download or count failed recently,
    // do not try again on every page turn (up to 10 s per host each time); wait 10 minutes.
    if (Date.now() < (countRetryAt.get(bookId) ?? 0)) return null;
    if (await failedRecently(bookId)) {
      countRetryAt.set(bookId, Date.now() + COUNT_RETRY_MS);
      return null;
    }
    const buffer = await loadEpubBytes(String(row.epub_path ?? ""));
    if (!buffer) {
      countRetryAt.set(bookId, Date.now() + COUNT_RETRY_MS);
      await markFailed(bookId);
      return null;
    }
    const n = await countLocationsFromEpub(buffer);
    if (n == null || !Number.isFinite(n) || n < 1) {
      countRetryAt.set(bookId, Date.now() + COUNT_RETRY_MS);
      await markFailed(bookId);
      return null;
    }
    countRetryAt.delete(bookId);

    await db`
      UPDATE books
      SET location_count = ${n}
      WHERE id = ${bookId}::uuid AND location_count IS NULL
    `;
    // Re-read in case another request stored a value first.
    const again = await db`SELECT location_count FROM books WHERE id = ${bookId}::uuid LIMIT 1`;
    const stored = Number((again[0] as { location_count?: number } | undefined)?.location_count);
    return Number.isFinite(stored) && stored > 0 ? Math.floor(stored) : n;
  } catch (err) {
    console.error("ensureBookLocationCount failed", bookId, err instanceof Error ? err.message : err);
    countRetryAt.set(bookId, Date.now() + COUNT_RETRY_MS);
    return null;
  }
}

/** Default finish rule: server length known and the kid has reached the last location. */
export function bookIsFinished(maxLocation: number, serverTotal: number | null): boolean {
  return (
    serverTotal != null &&
    Number.isFinite(serverTotal) &&
    serverTotal >= 1 &&
    Number.isFinite(maxLocation) &&
    maxLocation >= serverTotal - 1
  );
}

/**
 * Finish if the server count is known and either the default rule holds,
 * or a client/stored total is within max(2, 10% of server) of the server
 * count and maxLocation reaches that close total. A spoofed 10 is not close.
 */
export function bookIsFinishedWithTolerance(
  maxLocation: number,
  serverTotal: number | null,
  clientOrStoredTotal: number
): boolean {
  if (!bookIsFinished(maxLocation, serverTotal)) {
    if (serverTotal == null || !Number.isFinite(serverTotal) || serverTotal < 1) return false;
    const close = Number.isFinite(clientOrStoredTotal) && clientOrStoredTotal > 0
      ? Math.abs(clientOrStoredTotal - serverTotal) <= Math.max(2, Math.round(serverTotal * 0.1))
      : false;
    if (!close) return false;
    return maxLocation >= clientOrStoredTotal - 1;
  }
  return true;
}
