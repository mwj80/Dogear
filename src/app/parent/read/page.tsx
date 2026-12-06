import Link from "next/link";

export const metadata = { title: "Reading list" };
import CoverTile from "@/app/cover-tile";
import { ParentHeader } from "@/app/parent/header";
import { auth, currentUser } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { sql } from "@/lib/db";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { ensureSchema } from "@/lib/ensure-schema";

export default async function ParentReadPage() {
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();
  await ensureSchema();

  const books = (await db`
    SELECT id, slug, title, author, COALESCE(cover_url, '') AS cover_url, COALESCE(teaser, '') AS teaser
    FROM books
    WHERE COALESCE(drm_required, false) = false
      -- Imported books show only to the family whose kids hold them, or who already read them.
      AND (books.slug NOT LIKE 'gutenberg-%'
           OR EXISTS (
             SELECT 1 FROM kid_books kb JOIN children c ON c.id = kb.child_id
             WHERE kb.book_id = books.id AND c.household_id = ${household.household_id}::uuid)
           OR EXISTS (
             SELECT 1 FROM parent_progress pp
             WHERE pp.book_id = books.id AND pp.household_id = ${household.household_id}::uuid))
    ORDER BY title
  `) as { id: string; slug: string; title: string; author: string; cover_url: string; teaser: string }[];

  return (
    <main>
      <ParentHeader back />
      <h1>Read</h1>
      <p className="muted">Books you can read. Progress is saved separately from your kids.</p>
      {books.length === 0 ? (
        <div className="card"><p>No books available yet.</p></div>
      ) : (
        <div style={{ display: "grid", gap: "0.75rem" }}>
          {books.map((book) => (
            <Link key={book.id} href={`/parent/read/${book.slug}`} className="card" style={{ display: "flex", gap: "0.85rem", textDecoration: "none", color: "inherit" }}>
              <CoverTile src={book.cover_url} title={book.title} />
              <div>
                <strong>{book.title}</strong>
                {book.author && <span className="muted"> — {book.author}</span>}
                {book.teaser && <p className="muted" style={{ margin: "0.25rem 0 0", fontSize: "0.9rem" }}>{book.teaser}</p>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </main>
  );
}
