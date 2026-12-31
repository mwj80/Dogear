import { auth } from "@clerk/nextjs/server";
import { notFound, redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { localEpubPath } from "@/lib/gutenberg-classics";
import { ensureClassics } from "@/lib/ensure-classics";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";
import Reader from "../../../kid/[childId]/book/[slug]/reader";
import { BackLink } from "@/app/back-link";

export async function generateMetadata({
  params
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const rows = await sql()`SELECT title FROM books WHERE slug = ${slug} LIMIT 1`;
  const title = (rows[0] as { title?: string } | undefined)?.title;
  return title ? { title } : {};
}

export default async function ParentBookPage({
  params
}: {
  params: Promise<{ slug: string }>;
}) {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");
  const { slug } = await params;

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();
  await ensureClassics();

  const books = await db`
    SELECT id, title, author, epub_path, cover_url, teaser
    FROM books
    WHERE slug = ${slug} AND COALESCE(drm_required, false) = false
      -- P239: only a book in this family's library (same rule as the Read list and the book file download).
      AND (EXISTS (
             SELECT 1 FROM family_books f
             WHERE f.book_id = books.id AND f.household_id = ${household.household_id}::uuid)
           OR EXISTS (
             SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
             WHERE kb.book_id = books.id AND c.household_id = ${household.household_id}::uuid)
           OR EXISTS (
             SELECT 1 FROM parent_progress pp
             WHERE pp.book_id = books.id AND pp.household_id = ${household.household_id}::uuid))
    LIMIT 1
  `;
  if (!books[0]) notFound();
  const book = books[0] as { id: string; title: string; author: string; epub_path: string; cover_url: string | null; teaser: string | null };

  const progress = await db`
    SELECT max_location FROM parent_progress
    WHERE household_id = ${household.household_id}::uuid AND book_id = ${book.id}::uuid
    LIMIT 1
  `;
  const startLocation = Number((progress[0] as { max_location: number } | undefined)?.max_location ?? 0);

  return (
    <main>
      <header className="top">
        <BackLink href="/parent/read" place="books" />
      </header>
      <h1>{book.title}</h1>
      <p className="muted">{book.author}</p>
      <Reader
        childId=""
        bookId={book.id}
        title={book.title}
        author={book.author}
        epubPath={localEpubPath(slug) || book.epub_path}
        startLocation={startLocation}
        readThis={0}
        readAcross={0}
        rewards={[]}
        assignments={[]}
        today=""
        coverUrl={book.cover_url}
        teaser={book.teaser}
      />
    </main>
  );
}
