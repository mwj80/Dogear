import Link from "next/link";

/** Search box for Project Gutenberg on the teacher assign and edit pages. A plain GET form: the page
 *  reloads with ?q= and lists the new books it found in the Book list under "From Project Gutenberg". */
export function TeacherGutenbergSearch({
  q,
  hitCount,
  error,
  clearHref
}: {
  q: string;
  hitCount: number;
  error: string;
  clearHref: string;
}) {
  return (
    <div className="card">
      <h2>Find a book on Project Gutenberg</h2>
      <p className="muted">
        Search for any free public-domain book. Pick it in the Book list below; it is added to LitLoot when you
        save, and every kid in the class gets it.
      </p>
      <form key={q} method="get" style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
        <input
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search title or author"
          aria-label="Search Project Gutenberg by title or author"
          maxLength={100}
          style={{ flex: "1 1 12rem" }}
        />
        <button type="submit" className="btn secondary">Search</button>
        {q && <Link href={clearHref}>Clear</Link>}
      </form>
      {q && error && <p className="muted">{error}</p>}
      {q && !error && hitCount === 0 && (
        <p className="muted">No new Project Gutenberg books match that search. Books already in LitLoot are in the Book list below.</p>
      )}
      {q && hitCount > 0 && (
        <p className="muted">
          Found {hitCount} {hitCount === 1 ? "book" : "books"} on Project Gutenberg. Choose one in the Book list under &ldquo;From Project Gutenberg&rdquo;.
        </p>
      )}
    </div>
  );
}
