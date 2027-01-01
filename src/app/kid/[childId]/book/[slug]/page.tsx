import Link from "next/link";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { readKidSession, assertKidAccess } from "@/lib/kid-auth";
import { signOutKid } from "../../../sign-in/actions";
import { isUuid } from "@/lib/ids";
import { localEpubPath } from "@/lib/gutenberg-classics";
import { ensureClassics } from "@/lib/ensure-classics";
import { ensurePageLog } from "@/lib/page-log";
import { ensureSchema } from "@/lib/ensure-schema";
import { streakEndingToday } from "@/lib/check-unlocks";
import { rewardDisplayName } from "@/lib/reward-text";
import { dailyGoalPages } from "@/lib/goal-pages";
import { dayIn, dayOfIn } from "@/lib/today";
import { childTimeZone } from "@/lib/family-time-zone";
import Reader from "./reader";
import { OfflineBook } from "./offline-book";
import { BackLink } from "@/app/back-link";

export async function generateMetadata({
  params
}: {
  params: Promise<{ childId: string; slug: string }>;
}) {
  const { childId, slug } = await params;
  await assertKidAccess(childId);
  const rows = await sql()`SELECT title FROM books WHERE slug = ${slug} LIMIT 1`;
  const title = (rows[0] as { title?: string } | undefined)?.title;
  return title ? { title } : {};
}

export default async function BookPage({
  params
}: {
  params: Promise<{ childId: string; slug: string }>;
}) {
  const { childId, slug } = await params;
  await assertKidAccess(childId);
  if (!isUuid(childId)) notFound();
  const db = sql();
  await ensurePageLog();
  await ensureSchema();
  await ensureClassics();

  const kids = await db`
    SELECT id, display_name, COALESCE(can_self_purchase, false) AS can_self_purchase, household_id, daily_goal_pages
    FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  const books = await db`
    SELECT id, title, author, epub_path, cover_url, teaser FROM books WHERE slug = ${slug} LIMIT 1
  `;
  if (!kids[0] || !books[0]) notFound();
  const kid = kids[0] as { id: string; display_name: string; can_self_purchase: boolean; household_id: string | null; daily_goal_pages: number | null };

  const owned = await db`
    SELECT 1 FROM kid_books WHERE child_id = ${childId}::uuid AND book_id = ${books[0].id}::uuid LIMIT 1
  `;
  if (!owned[0]) {
    return (
      <main className="narrow">
        <header className="top">
          <BackLink href={`/kid/${childId}`} place="Kid Home" />
        </header>
        <h1>Not on your reader</h1>
        <p>This book is not on your reader yet. Ask a parent to add or buy it, or buy it yourself if you have permission.</p>
        {/* P422 (Matt, Dec 13): a teen with no linked parent is pointed to the Link to a parent card on Kid Home. */}
        {!kid.household_id && (
          <p className="muted">No parent linked yet? Tap “Link to a parent” on <Link href={`/kid/${childId}`}>your home page</Link> first.</p>
        )}
        {kid.can_self_purchase && (
          <p>
            <Link href={`/kid/${childId}/shop`}>Shop for books</Link>
          </p>
        )}
      </main>
    );
  }


  const book = books[0] as {
    id: string;
    title: string;
    author: string;
    cover_url: string | null;
    teaser: string | null;
    epub_path: string;
  };

  const progress = await db`
    SELECT max_location, total_locations, current_cfi
    FROM progress
    WHERE child_id = ${kid.id}::uuid AND book_id = ${book.id}::uuid
    LIMIT 1
  `;
  const startLocation = progress[0]
    ? Number((progress[0] as { max_location: number }).max_location)
    : 0;

  const read = await db`
    SELECT
      COALESCE(SUM(pages) FILTER (WHERE book_id = ${book.id}::uuid), 0)::int AS this_book,
      COALESCE(SUM(pages), 0)::int AS across
    FROM page_log
    WHERE child_id = ${kid.id}::uuid
  `;
  const readThis = Number((read[0] as { this_book: number } | undefined)?.this_book ?? 0);
  const readAcross = Number((read[0] as { across: number } | undefined)?.across ?? 0);

  // P186: the reading day follows the family's time zone.
  const timeZone = await childTimeZone(kid.id);
  const today = dayIn(timeZone);
  const dayRows = await db`
    SELECT day::text AS day, book_id::text AS book_id, SUM(pages)::int AS pages
    FROM page_log
    WHERE child_id = ${kid.id}::uuid
    GROUP BY day, book_id
  `;
  const thisByDay = new Map<string, number>();
  const anyByDay = new Map<string, number>();
  for (const entry of dayRows as { day: string; book_id: string; pages: number }[]) {
    const pages = Number(entry.pages);
    anyByDay.set(entry.day, (anyByDay.get(entry.day) ?? 0) + pages);
    if (entry.book_id === book.id) thisByDay.set(entry.day, pages);
  }

  const rewards = (await db`
    SELECT id, face_value, reward_type, cost_cents, status, criteria_type, scope,
           (criteria_json->>'pages')::int AS pages,
           (criteria_json->>'days')::int AS days,
           criteria_json->>'mode' AS mode,
           (criteria_json->>'pages_at_create')::int AS pages_at_create,
           created_at::text AS created_at
    FROM rewards
    WHERE child_id = ${kid.id}::uuid
      AND criteria_type IN ('finish_book', 'total_pages', 'daily_streak')
      AND (book_id = ${book.id}::uuid OR scope = 'any')
    ORDER BY created_at
  `) as {
    id: string;
    face_value: string;
    cost_cents: number;
    status: string;
    criteria_type: string;
    scope: string;
    pages: number | null;
    days: number | null;
    mode: string | null;
    pages_at_create: number | null;
    created_at: string | null;
  }[];

  // P599: display only. Old custom rewards saved as "Custom (no gift card)" show as "Family reward" in the reader.
  for (const reward of rewards as { face_value: string; reward_type?: string | null }[]) {
    reward.face_value = rewardDisplayName(reward.face_value, reward.reward_type);
  }
  const assignments = (await db`
    SELECT a.id::text AS id, cl.name AS class_name, a.title, a.criteria_type,
           (a.criteria_json->>'pages')::int AS pages,
           a.due_date::text AS due_date
    FROM enrollments e
    JOIN classes cl ON cl.id = e.class_id
    JOIN assignments a ON a.class_id = e.class_id
    WHERE e.child_id = ${kid.id}::uuid AND a.book_id = ${book.id}::uuid
    ORDER BY a.due_date NULLS LAST, a.created_at
  `) as {
    id: string;
    class_name: string;
    title: string;
    criteria_type: string;
    pages: number | null;
    due_date: string | null;
  }[];

  const withStreak = rewards.map((reward) => {
    if (reward.criteria_type !== "daily_streak" || !reward.pages) {
      return { ...reward, streak: 0, todayPages: 0 };
    }
    // P418: count only days from the reward's start day (family time zone), like the kid home and the unlock check
    // (P35/P186). The reader showed older reading days as part of a new streak reward's progress.
    const all = reward.scope === "any" ? anyByDay : thisByDay;
    const since = dayOfIn(timeZone, reward.created_at);
    const source = since ? new Map([...all].filter(([day]) => day >= since)) : all;
    return {
      ...reward,
      streak: streakEndingToday(source, today, reward.pages),
      todayPages: source.get(today) ?? 0
    };
  });

  const epubPath = localEpubPath(slug) || book.epub_path;
  const startCfi = (progress[0] as { current_cfi?: string } | undefined)?.current_cfi ?? null;
  const initialTotal = Number((progress[0] as { total_locations?: number } | undefined)?.total_locations ?? 0);
  const ownSession = (await readKidSession()) === kid.id;

  return (
    <main className="narrow">
      <header className="top">
        <BackLink href={`/kid/${kid.id}`} place="Kid Home" />
        {ownSession && (
          <form action={signOutKid}>
            <button type="submit" style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", font: "inherit", padding: "0 0.4rem", minHeight: "44px" }}>Sign out</button>
          </form>
        )}
      </header>
      <h1>{book.title}</h1>
      <p>
        {book.author} · Reading as {kid.display_name}
      </p>
      <Reader
        childId={kid.id}
        bookId={book.id}
        epubPath={epubPath}
        startLocation={startLocation}
        startCfi={startCfi}
        initialTotal={initialTotal}
        readThis={readThis}
        readAcross={readAcross}
        todayPages={anyByDay.get(today) ?? 0}
        // P589: display only. The daily goal and the streak so far, from data this page already loads.
        dailyGoal={dailyGoalPages(kid.daily_goal_pages)}
        streakBefore={streakEndingToday(anyByDay, today, dailyGoalPages(kid.daily_goal_pages)) - ((anyByDay.get(today) ?? 0) >= dailyGoalPages(kid.daily_goal_pages) ? 1 : 0)}
        title={book.title}
        author={book.author}
        coverUrl={book.cover_url}
        teaser={book.teaser}
        rewards={withStreak}
        assignments={assignments}
        today={today}
      />
      {/* P590: display only. A short note about goal pages, tucked behind a small "?" tap. */}
      <details className="goal-pages-help">
        <summary aria-label="What are goal pages?">?</summary>
        <span className="muted">Goal pages are bigger than book pages.</span>
      </details>
      {/* P263: only the kid themself (not a parent viewing the page) lists the book for offline reading. */}
      {ownSession && (
        <OfflineBook
          kid={kid.id}
          book={{ bookId: book.id, slug, title: book.title, author: book.author, epubPath, startLocation, startCfi, initialTotal, readThis, readAcross, today }}
        />
      )}
    </main>
  );
}
