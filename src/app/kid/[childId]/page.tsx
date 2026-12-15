import { kidSecret } from "@/lib/kid-secret";
import Link from "next/link";
import { SubmitButton } from "@/app/submit-button";
import { joinClassAsKid } from "./join-actions";
import { hideReward, unhideReward } from "./reward-actions";
import { signOutKid } from "../sign-in/actions";
import { notFound } from "next/navigation";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { ensurePageLog } from "@/lib/page-log";
import { ensureSchema } from "@/lib/ensure-schema";
import { refreshKidShelf } from "@/lib/family-books";
import { activePaidRewardsPassingCheck, streakEndingToday } from "@/lib/check-unlocks";
import { dayIn, dayOfIn, weekdayOf } from "@/lib/today";
import { childTimeZone } from "@/lib/family-time-zone";
import { countText, dailyGoalPages, pagesText } from "@/lib/goal-pages";
// P456 (Matt, Dec 14): book prices under $1 read as cents (50¢), like the shop.
import { centsText } from "@/lib/book-pricing";
import { KID_HELD_MESSAGE } from "@/lib/payout-rules";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { KID_DAILY_LIMIT_MESSAGE, paidUnlocksToday, waitingOnDailyLimit } from "@/lib/daily-unlock-wait";
import { readKidSession, assertKidAccess } from "@/lib/kid-auth";
import CopyCode from "@/app/copy-code";
import { createHmac } from "crypto";
import { cookies } from "next/headers";
import { createLinkCode } from "./link-actions";
import { setMyAvatar } from "./avatar-actions";
import { changeMyUsername } from "./username-actions";
import { changeMyPin } from "./pin-actions";
import { USERNAME_CHANGE_MESSAGES, usernameChangeNotice, type UsernameChangeError } from "@/lib/username";
import { Avatar, AvatarPicker } from "@/app/avatar";

const LINK_COOKIE = "lit_link"; // set by createLinkCode

function daysUntil(due: string, today: string) {
  return Math.round(
    (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000
  );
}

function dueLabel(due: string | null, today: string, done: boolean) {
  if (!due) return "";
  const days = daysUntil(due, today);
  if (done) return `due ${due}`;
  if (days < 0) return `due ${due} · overdue`;
  if (days === 0) return "due today";
  if (days === 1) return "due tomorrow · 1 day left";
  return `due ${due} · ${days} days left`;
}

function criteriaLabel(
  type: string,
  pages: number | null,
  title: string | null,
  scope: string,
  mode: string | null,
  days: number | null
) {
  if (type === "daily_streak") {
    const where = scope === "any" ? "in any book" : `in ${title}`;
    return `reading ${countText(pages, "page")} a day for ${countText(days, "day")} ${where}`;
  }
  if (scope === "any") return `reading ${pagesText(Number(pages))} in any book`;
  if (type === "finish_book") return `finishing ${title}`;
  if (mode === "read") return `reading ${pagesText(Number(pages))} in ${title}`;
  return `reaching page ${pages} in ${title}`;
}


function decodeEscapes(s: string) {
  if (!s) return s;
  return s.split("\\u2192").join("→").split("\u2192").join("→");
}

function sourceBadge(source: string | null, drm: boolean) {
  if (drm) return "DRM · native reader soon";
  if (source === "gutenberg" || !source) return "Public domain";
  // P463 (Matt, Dec 14): a friendly label instead of the raw source name.
  const known: Record<string, string> = { standardebooks: "Standard Ebooks", "standard-ebooks": "Standard Ebooks", standard_ebooks: "Standard Ebooks", licensed: "Licensed" };
  const key = source.trim().toLowerCase();
  if (known[key]) return known[key];
  return key.split(/[\s_-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || source;
}

export async function generateMetadata({
  params
}: {
  params: Promise<{ childId: string }>;
}) {
  const { childId } = await params;
  if (!isUuid(childId)) return { title: "Kid" };
  await assertKidAccess(childId);
  const rows = await sql()`SELECT display_name FROM children WHERE id = ${childId}::uuid LIMIT 1`;
  const name = (rows[0] as { display_name?: string } | undefined)?.display_name;
  return { title: name ? `${name}'s books` : "Kid" };
}

export default async function KidHomePage({
  params,
  searchParams
}: {
  params: Promise<{ childId: string }>;
  searchParams: Promise<{ requested?: string; join?: string; class?: string; updated?: string; link?: string; avatar?: string; uname?: string; pin?: string; used?: string; created?: string }>;
}) {
  const { childId } = await params;
  await assertKidAccess(childId);
  if (!isUuid(childId)) notFound();
  const query = await searchParams;
  void query.updated;
  const session = await readKidSession();
  const isOwnSession = session === childId;
  const requested = query.requested === "1";
  // P337: a game request that could not be saved comes back here with a short reason (was an error page).
  const requestProblem = query.requested === "toomany"
    ? "Too many requests are waiting for a grown-up. Ask a grown-up to look at them first."
    : query.requested === "missing"
      ? "Pick a game and type the account name, then send it again."
      : "";
  const join = query.join;
  const db = sql();
  await ensurePageLog();
  await ensureSchema();
  // P236: family books on this kid's shelf, current class books given, ended class books removed (self-repair;
  // never blocks the page).
  try {
    await refreshKidShelf(childId);
  } catch (e) {
    console.error("refresh kid shelf failed", e);
  }

  const kids = await db`
    SELECT id, display_name, daily_goal_pages,
           COALESCE(can_self_purchase, false) AS can_self_purchase,
           COALESCE(show_reward_codes, false) AS show_reward_codes,
           household_id, username, avatar, linked_at::text AS linked_at,
           (linked_at IS NOT NULL AND linked_at > now() - interval '14 days') AS recently_linked
    FROM children WHERE id = ${childId}::uuid LIMIT 1
  `;
  if (!kids[0]) notFound();

  // P140/P144: tell the kid when their username changed (shown for 14 days). Wording depends on who did it.
  const unameChange = (isOwnSession
    ? await db`
        SELECT new_username, changed_by, reason FROM username_changes
        WHERE child_id = ${childId}::uuid AND created_at > now() - interval '14 days'
        ORDER BY created_at DESC LIMIT 1`
    : []) as { new_username: string; changed_by: string; reason: string | null }[];
  const unameNotice = unameChange[0] ? usernameChangeNotice(unameChange[0]) : null;

  // P186: reading days (today, streaks, the 14-day chart) follow the family's time zone.
  const timeZone = await childTimeZone(childId);
  const today = dayIn(timeZone);

  const books = await db`
    SELECT b.slug, b.title, b.author,
           COALESCE(b.source, 'gutenberg') AS source,
           COALESCE(b.drm_required, false) AS drm_required,
           COALESCE(kb.source, 'legacy') AS shelf_source
    FROM books b JOIN kid_books kb ON kb.book_id = b.id
    WHERE kb.child_id = ${childId}::uuid ORDER BY b.title
  `;

  const log = (await db`
    SELECT day::text AS day, book_id::text AS book_id, SUM(pages)::int AS pages
    FROM page_log
    WHERE child_id = ${childId}::uuid
    GROUP BY day, book_id
  `) as { day: string; book_id: string; pages: number }[];
  const byDay = new Map<string, number>();
  const byBook = new Map<string, number>();
  let across = 0;
  for (const entry of log) {
    const pages = Number(entry.pages);
    byDay.set(entry.day, (byDay.get(entry.day) ?? 0) + pages);
    byBook.set(entry.book_id, (byBook.get(entry.book_id) ?? 0) + pages);
    across += pages;
  }

  const progress = (await db`
    SELECT p.book_id::text AS book_id, b.slug, b.title, p.max_location,
           COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations
    FROM progress p
    JOIN books b ON b.id = p.book_id
    WHERE p.child_id = ${childId}::uuid
    ORDER BY p.updated_at DESC
  `) as {
    book_id: string;
    slug: string;
    title: string;
    max_location: number;
    total_locations: number;
  }[];
  const progressByBook = new Map(progress.map((p) => [p.book_id, p]));

  const rewards = (await db`
    SELECT r.id, r.face_value, r.status, r.criteria_type, r.scope, r.cost_cents, r.reward_type,
           r.book_id::text AS book_id,
           (r.criteria_json->>'pages')::int AS pages,
           (r.criteria_json->>'days')::int AS days,
           r.criteria_json->>'mode' AS mode,
           (r.criteria_json->>'pages_at_create')::int AS pages_at_create,
           r.created_at::text AS created_at,
           r.unlocked_at::text AS unlocked_at,
           r.kid_hidden_at::text AS kid_hidden_at,
           b.title, b.slug,
           rr.code, rr.status AS release_status
    FROM rewards r
    LEFT JOIN books b ON b.id = r.book_id
    LEFT JOIN reward_releases rr ON rr.reward_id = r.id
    WHERE r.child_id = ${childId}::uuid
    ORDER BY r.status, r.created_at
  `) as {
    id: string;
    face_value: string;
    status: string;
    criteria_type: string;
    scope: string;
    cost_cents: number | null;
    reward_type: string | null;
    book_id: string | null;
    pages: number | null;
    days: number | null;
    mode: string | null;
    pages_at_create: number | null;
    created_at: string | null;
    unlocked_at: string | null;
    kid_hidden_at: string | null;
    title: string | null;
    slug: string | null;
    code: string | null;
    release_status: string | null;
  }[];
  const paidToday = paidUnlocksToday(rewards);
  // P206: the message only shows for a reward the unlock check would unlock but for the daily limit (same tests as the check).
  const passingCheck = paidToday > 0 && rewards.some((r) => r.status === "active") ? await activePaidRewardsPassingCheck(childId) : new Set<string>();
  const visible = rewards.filter((r) => !(r.status === "unlocked" && r.kid_hidden_at));
  const hidden = rewards.filter((r) => r.status === "unlocked" && r.kid_hidden_at);

  const assignments = (await db`
    SELECT cl.id::text AS class_id, cl.name AS class_name, a.title, a.criteria_type,
           (a.criteria_json->>'pages')::int AS pages,
           a.due_date::text AS due_date,
           b.title AS book_title, b.slug, b.price_cents,
           EXISTS (
             SELECT 1 FROM kid_books kb
             WHERE kb.child_id = e.child_id AND kb.book_id = a.book_id
           ) AS owned,
           COALESCE(p.max_location, 0) AS max_location,
           COALESCE(NULLIF(p.total_locations, 0), b.location_count, 0) AS total_locations
    FROM enrollments e
    JOIN classes cl ON cl.id = e.class_id
    JOIN assignments a ON a.class_id = e.class_id
    JOIN books b ON b.id = a.book_id
    LEFT JOIN progress p ON p.child_id = e.child_id AND p.book_id = a.book_id
    WHERE e.child_id = ${childId}::uuid
    ORDER BY a.due_date NULLS LAST, a.created_at
  `) as {
    class_id: string;
    class_name: string;
    title: string;
    criteria_type: string;
    pages: number | null;
    due_date: string | null;
    book_title: string;
    slug: string;
    price_cents: number;
    owned: boolean;
    max_location: number;
    total_locations: number;
  }[];

  const kid = kids[0] as {
    id: string;
    display_name: string;
    can_self_purchase: boolean;
    daily_goal_pages: number;
    show_reward_codes: boolean;
    household_id: string | null;
    username: string | null;
    avatar: string | null;
    linked_at: string | null;
    recently_linked: boolean;
  };
  // P133: the one-time parent link code is only ever in the teen's own short-lived cookie. Show it while
  // it is still unused and unexpired.
  let linkCode = "";
  if (isOwnSession && !kid.household_id) {
    const raw = (await cookies()).get(LINK_COOKIE)?.value ?? "";
    const [cookieChild, cookieCode] = raw.split(".");
    if (cookieChild === kid.id && cookieCode) {
      const hash = createHmac("sha256", `link:${kidSecret()}`).update(cookieCode).digest("hex");
      const live = await db`
        SELECT 1 FROM parent_link_codes
        WHERE child_id = ${kid.id}::uuid AND code_hash = ${hash} AND used_at IS NULL AND expires_at > now()
        LIMIT 1
      `;
      if (live[0]) linkCode = `${cookieCode.slice(0, 5)}-${cookieCode.slice(5)}`;
    }
  }
  const linkLimited = query.link === "limit";
  const goal = dailyGoalPages(kid.daily_goal_pages);
  const pagesToday = byDay.get(today) ?? 0;
  const goalMet = pagesToday >= goal;
  const streak = streakEndingToday(byDay, today, goal);
  const WEEKDAY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
  const last14 = Array.from({ length: 14 }, (_, i) => {
    const day = dayIn(timeZone, i - 13);
    return {
      day,
      label: WEEKDAY[weekdayOf(day)],
      pages: byDay.get(day) ?? 0,
      isToday: day === today
    };
  });
  const chartMax = Math.max(goal, ...last14.map((d) => d.pages), 1);
  // P130: classes the kid has joined that have no assignments yet were invisible (only classes with
  // assignments were listed), so a kid who just joined saw nothing but a one-time banner.
  // P203: "Joined X." names the class from its id (?class=<class id>), only if this kid is enrolled in it.
  // No class text is taken from the URL; a failed lookup says "the class".
  let joinedClass = "";
  if ((query.join === "ok" || query.join === "already") && isUuid(String(query.class ?? ""))) {
    try {
      const joined = (await db`
        SELECT cl.name FROM enrollments e JOIN classes cl ON cl.id = e.class_id
        WHERE e.child_id = ${childId}::uuid AND e.class_id = ${String(query.class)}::uuid LIMIT 1
      `) as { name: string }[];
      joinedClass = String(joined[0]?.name ?? "");
    } catch {
      // generic wording below
    }
  }
  const enrolledRows = (await db`
    SELECT cl.id::text AS class_id, cl.name AS class_name
    FROM enrollments e JOIN classes cl ON cl.id = e.class_id
    WHERE e.child_id = ${childId}::uuid
    ORDER BY cl.name, cl.id
  `) as { class_id: string; class_name: string }[];
  // P363: classes are told apart by id, not name. Two classes with the same name (say two teachers' "Reading") used to
  // merge into one group, and an empty class named like another class was not listed at all.
  const emptyClasses = enrolledRows.filter(
    (r, i) => enrolledRows.findIndex((x) => x.class_id === r.class_id) === i && !assignments.some((a) => a.class_id === r.class_id)
  );
  const classIds = [...new Set(assignments.map((a) => a.class_id))];
  const classStatuses = classIds.map((id) => {
    const rows = assignments.filter((a) => a.class_id === id);
    const name = rows[0]?.class_name ?? "";
    let classOverdue = 0;
    let allDone = rows.length > 0;
    for (const assignment of rows) {
      const max = Number(assignment.max_location);
      const total = Number(assignment.total_locations);
      const target = Number(assignment.pages ?? 0);
      const done =
        assignment.criteria_type === "finish_book"
          ? total > 0 && max >= total - 1
          : max >= target;
      if (!done) allDone = false;
      if (!done && assignment.due_date && assignment.due_date < today) classOverdue += 1;
    }
    const status: "overdue" | "done" | "open" = classOverdue > 0
      ? "overdue"
      : allDone
        ? "done"
        : "open";
    return { id, name, status, overdue: classOverdue, assignments: rows.length };
  });

  type ShelfBook = { slug: string; title: string; author: string };
  // P526 (Matt, Dec 14): when the most recently read book on the shelf is finished (shown as 100% read), the card
  // points to the most recently read unfinished book instead. The finished book stays only if no read book on the
  // shelf is unfinished. Display selection only; nothing about saved progress changes.
  const shelfProgress = progress.filter((row) =>
    books.some((b) => (b as ShelfBook).slug === row.slug)
  );
  const isFinishedRow = (row: { max_location: number; total_locations: number }) => {
    const total = Number(row.total_locations);
    return total > 0 && Number(row.max_location) >= total - 1;
  };
  const continueProgress = shelfProgress.find((row) => !isFinishedRow(row)) ?? shelfProgress[0];
  let continueSlug = "";
  let continueTitle = "";
  let continueAuthor = "";
  let continuePct = 0;
  if (continueProgress) {
    const shelf = books.find((b) => (b as ShelfBook).slug === continueProgress.slug) as ShelfBook | undefined;
    continueSlug = continueProgress.slug;
    continueTitle = shelf?.title ?? continueProgress.title;
    continueAuthor = shelf?.author ?? "";
    const total = Number(continueProgress.total_locations);
    continuePct = bookPercent(Number(continueProgress.max_location), total);
  } else if (books.length > 0) {
    const shelf = books[0] as ShelfBook;
    continueSlug = shelf.slug;
    continueTitle = shelf.title;
    continueAuthor = shelf.author ?? "";
  }
  // P158: an unfinished, owned teacher assignment comes before the last-read book.
  const assignmentBook = assignments.find((a) => {
    if (!a.owned || !books.some((b) => (b as ShelfBook).slug === a.slug)) return false;
    const max = Number(a.max_location);
    const total = Number(a.total_locations);
    const target = Number(a.pages ?? 0);
    const done =
      a.criteria_type === "finish_book"
        ? total > 0 && max >= total - 1
        : max >= target;
    return !done;
  });
  let continueAssignment: string | null = null;
  if (assignmentBook) {
    const shelf = books.find((b) => (b as ShelfBook).slug === assignmentBook.slug) as ShelfBook | undefined;
    continueSlug = assignmentBook.slug;
    continueTitle = shelf?.title ?? assignmentBook.book_title;
    continueAuthor = shelf?.author ?? "";
    continuePct = bookPercent(Number(assignmentBook.max_location), Number(assignmentBook.total_locations));
    continueAssignment = `${assignmentBook.class_name}: ${assignmentBook.title}`;
  }
  const continueHasProgress = continuePct > 0;
  const continueLabel = continueAssignment
    ? "Your teacher’s assignment"
    : continueHasProgress
      ? "Continue reading"
      : "Start reading";
  const todayPct = Math.min(100, Math.round((pagesToday / Math.max(goal, 1)) * 100));

  return (
    <main>
      <header className="top">
        {isOwnSession ? (
          <>
            <Link href="/">✨ LitLoot</Link>
            <form action={signOutKid}>
              <button type="submit" style={{ background: "none", border: "none", color: "#fff", cursor: "pointer", font: "inherit", padding: "0 0.4rem", minHeight: "44px" }}>Sign out</button>
            </form>
          </>
        ) : (
          <Link href="/parent">Back to parent</Link>
        )}
      </header>
      <h1 style={{ color: "var(--ink)", display: "flex", alignItems: "center", gap: "0.6rem" }}>
        <Avatar id={kid.id} name={kid.display_name} avatar={kid.avatar} size={44} />
        <span>Hi, {kid.display_name}</span>
      </h1>
      {/* P432 (Matt, Dec 13): right after a teen makes their own account (kid/create sends ?created=1). Fixed text only. */}
      {isOwnSession && !kid.household_id && query.created === "1" && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Account created! Link to a parent so they can add books and rewards.</p>
        </div>
      )}
      {isOwnSession && (
        <details open={!kid.avatar} style={{ marginBottom: "0.5rem" }}>
          <summary className="btn btn-secondary kid-setting-toggle">
            {kid.avatar ? "Change my avatar" : "Pick my avatar"}
          </summary>
          <AvatarPicker childId={kid.id} current={kid.avatar} action={setMyAvatar} />
        </details>
      )}
      {/* P439: saving an avatar sent ?avatar=saved, but Kid Home never read it, so the kid got no word that it saved
          (the "Change my avatar" section also closes again once the kid has an avatar). Only the kid's own session. */}
      {isOwnSession && query.avatar === "saved" && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Avatar saved.</p>
        </div>
      )}
      <p>{kid.household_id ? "Pick a book and earn your rewards." : "Pick a book. Join a class with your teacher’s code for assignments."}</p>
      {isOwnSession && !kid.household_id && (
        <p className="muted" style={{ marginTop: "0.5rem" }}>
          <Link href={`/kid/${kid.id}/delete`}>Delete my account</Link>
        </p>
      )}
      {isOwnSession && kid.username && (
        <p className="muted" style={{ marginTop: "0.25rem" }}>Your username: <strong>{kid.username}</strong> (sign in with it and your PIN)</p>
      )}

      {query.used === "paused" && (
        <div className="card" style={{ borderColor: "#c62828" }}>
          <p className="overdue" role="alert">Rewards can&apos;t be marked used right now. Ask your parent.</p>
        </div>
      )}
      {isOwnSession && query.pin === "changed" && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">PIN saved. From now on sign in with your username and your new PIN.</p>
        </div>
      )}
      {isOwnSession && query.pin && query.pin !== "changed" && (
        <div className="card" style={{ borderColor: "#c62828" }}>
          <p className="overdue" role="alert">
            {query.pin === "mismatch"
              ? "The two PINs don't match."
              : query.pin === "easy"
                ? "Please pick a less obvious PIN (not 0000, 1234 or other easy ones)."
                : query.pin === "pin"
                  ? "PIN must be 4 digits."
                  : query.pin === "same"
                    ? "Pick a different PIN from the one you have now."
                    : query.pin === "wrong" || query.pin === "no"
                      ? "That current PIN isn't right."
                      : query.pin === "locked"
                        ? "Too many tries. This account is locked for an hour."
                        : query.pin === "locked24"
                        ? "Too many tries today. PIN changes are locked for 24 hours. Ask a grown-up for help."
                        : query.pin === "missing"
                          ? "Enter your current PIN and a new PIN twice."
                          : query.pin === "forbidden"
                            ? "That change could not be saved. Try again from this page."
                            : "That PIN could not be saved."}
          </p>
        </div>
      )}

      {unameNotice && (
        <div className="card" style={{ borderColor: "#f9a825" }}>
          <p>
            {unameNotice.lead} From now on sign in with <strong>{unameNotice.username}</strong> and your
            PIN.
          </p>
        </div>
      )}

      {isOwnSession && kid.username && !kid.household_id && (
        // P420: open after a username save, so "Username saved." or the reason it failed is seen (like Change my PIN).
        <details open={!!query.uname} style={{ marginBottom: "0.5rem" }}>
          <summary className="btn btn-secondary kid-setting-toggle">
            Change my username
          </summary>
          <p className="muted">
            3-20 letters, numbers or _, not your real name. You can change it up to 3 times in 30 days; the
            old one can&apos;t be taken by anyone else for 30 days. After you link to a parent, only they can
            change it.
          </p>
          {query.uname === "changed" ? (
            <p className="unlocked" role="status">Username saved. From now on sign in with your new username and your PIN.</p>
          ) : query.uname === "linked" ? (
            <p className="muted">A parent is linked to this account, so only they can change your username.</p>
          ) : query.uname && query.uname in USERNAME_CHANGE_MESSAGES ? (
            <p className="overdue" role="alert">{USERNAME_CHANGE_MESSAGES[query.uname as UsernameChangeError]}</p>
          ) : null}
          <form action={changeMyUsername} className="inline-form">
            <input type="hidden" name="child_id" value={kid.id} />
            <label>
              New username
              <input name="username" required minLength={3} maxLength={20} pattern="[A-Za-z0-9_]{3,20}" autoComplete="off" autoCapitalize="none" />
            </label>
            <SubmitButton className="btn secondary" pendingLabel="Saving…">Save username</SubmitButton>
          </form>
        </details>
      )}
      {isOwnSession && kid.username && (!kid.household_id || kid.linked_at) && (
        <details open={!!(query.pin && query.pin !== "changed")} style={{ marginBottom: "0.5rem" }}>
          <summary className="btn btn-secondary kid-setting-toggle">
            Change my PIN
          </summary>
          <p className="muted">Enter your current PIN, then a new 4-digit PIN twice. Other signed-in devices will need to sign in again.</p>
          <form action={changeMyPin} className="inline-form">
            <input type="hidden" name="child_id" value={kid.id} />
            <label>
              Current PIN
              <input name="current_pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="current-password" placeholder="4 digits" />
            </label>
            <label>
              New PIN
              <input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" placeholder="4 digits" />
            </label>
            <label>
              PIN again
              <input name="pin2" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" placeholder="4 digits" />
            </label>
            <SubmitButton className="btn secondary" pendingLabel="Saving…">Save PIN</SubmitButton>
          </form>
        </details>
      )}
      {isOwnSession && kid.household_id && kid.recently_linked && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked">You&apos;re now linked to a parent&apos;s family, so rewards can unlock. Keep signing in with your username and PIN.</p>
        </div>
      )}
      {isOwnSession && !kid.household_id && (
        <div className="card" style={{ borderColor: "var(--muted)" }}>
          <p className="muted">No parent linked yet. To let a parent add rewards, tap the button and give them the code. It works once and expires in 24 hours.</p>
          {linkCode ? (
            <>
              <p style={{ fontWeight: 600, fontSize: "1.3rem", letterSpacing: "0.12em" }}>{linkCode}</p>
              {/* P527 (Matt, Dec 14): while a code is showing, offer a new one. Same action as "Link to a parent":
                  it cancels the unused old code and counts toward the same daily limit. */}
              <form action={createLinkCode} style={{ margin: "0 0 0.4rem" }}>
                <input type="hidden" name="child_id" value={kid.id} />
                <SubmitButton className="btn secondary btn-sm" pendingLabel="Making code…">Make a new code</SubmitButton>
              </form>
            </>
          ) : (
            <form action={createLinkCode}>
              <input type="hidden" name="child_id" value={kid.id} />
              <SubmitButton pendingLabel="Making code…">Link to a parent</SubmitButton>
            </form>
          )}
          {linkCode && <p className="muted">The parent enters it under Classes → &quot;Link a teen account&quot;. This code is shown here for 15 minutes; make a new one any time.</p>}
          {linkLimited && <p className="overdue" role="alert">Too many codes today. Try again tomorrow.</p>}
        </div>
      )}
      {requestProblem && (
        <div className="card" style={{ borderColor: "#d32f2f" }} data-request-problem="">
          <p className="overdue" role="alert">{requestProblem}</p>
        </div>
      )}
      {requested && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Request sent. A parent will approve it before it is used.</p>
        </div>
      )}
      {join === "ok" && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">Joined {joinedClass || "the class"}.{kid.household_id ? " Your parent has been notified." : ""}</p>
        </div>
      )}
      {join === "already" && (
        <div className="card" style={{ borderColor: "#2e7d32" }}>
          <p className="unlocked" role="status">You&apos;re already in {joinedClass || "that class"}.</p>
        </div>
      )}
      {join === "bad" && (
        <div className="card" style={{ borderColor: "#c62828" }}>
          <p role="alert">That class code was not found. Check with your teacher and try again.</p>
        </div>
      )}
      {join === "locked" && (
        <div className="card" style={{ borderColor: "#c62828" }}>
          <p role="alert">Too many wrong class codes. Wait an hour, or ask your teacher to check the code.</p>
        </div>
      )}
      {join === "missing" && (
        <div className="card" style={{ borderColor: "#c62828" }}>
          <p role="alert">Enter the class code your teacher gave you.</p>
        </div>
      )}

      {continueSlug && (
        <div className="card">
          <p className="section-head">{continueLabel}</p>
          <h2 style={{ textDecoration: "none", margin: "0.2rem 0" }}>{continueTitle}</h2>
          {continueAuthor && <p className="muted" style={{ margin: "0 0 0.35rem" }}>{continueAuthor}</p>}
          {continueAssignment && (
            <p className="muted" style={{ margin: "0 0 0.35rem" }}>{continueAssignment}</p>
          )}
          {continueHasProgress && (
            <>
              <div
                className="progress-bar"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={continuePct}
                aria-label="Book progress"
              >
                <div className="progress-fill" style={{ width: `${continuePct}%` }} />
              </div>
              <p className="muted" style={{ margin: "0.15rem 0 0.6rem" }}>{continuePct}% read</p>
            </>
          )}
          <Link className="btn btn-lg btn-block" href={`/kid/${kid.id}/book/${continueSlug}`}>Read</Link>
        </div>
      )}

      <div className="card" style={{ borderColor: goalMet ? "var(--ok)" : undefined }}>
        <p style={{ margin: "0 0 0.2rem", color: "var(--ink)", fontWeight: 600 }}>
          Today: {pagesToday} / {goal} {goal === 1 ? "page" : "pages"}
          {goalMet ? " · Goal met!" : ` · ${goal - pagesToday} left`}
        </p>
        <div className="progress-bar">
          <div className={`progress-fill${pagesToday === 0 ? " low" : !goalMet ? " mid" : ""}`} style={{ width: `${todayPct}%` }} />
        </div>
        <p className={streak > 0 ? "unlocked" : "muted"} style={{ margin: 0 }}>
          {streak > 0
            ? `${streak}-day streak`
            : "No streak yet — read today to start one"}
        </p>
      </div>
      <div className="card">
        <h2>Last 14 days</h2>
        <p className="muted">Pages read. Green bars met the {goal}-page goal.</p>
        <div className="chart">
          {last14.map((d) => {
            const met = d.pages >= goal;
            return (
              <div key={d.day} className={`chart-col${d.isToday ? " today" : ""}`}>
                <div className="chart-track">
                  <div
                    className={`chart-bar${met ? " on" : ""}`}
                    style={{ height: `${d.pages > 0 ? Math.max(Math.round((d.pages / chartMax) * 100), 8) : 0}px` }}
                    title={countText(d.pages, "page")}
                  />
                </div>
                <span>{d.pages}</span>
                <span>{d.label}</span>
              </div>
            );
          })}
        </div>
      </div>
      {emptyClasses.length > 0 && (
        <div className="card">
          <h2>{assignments.length > 0 ? "Other classes" : "Classes"}</h2>
          <ul className="reward-list">
            {emptyClasses.map((c) => (
              <li key={c.class_id}>
                {c.class_name} <span className="muted">· no assignments yet</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {assignments.length > 0 && (
        <div className="card">
          <h2>Classes</h2>
          {classIds.map((classId) => {
            const classItems = assignments.filter((a) => a.class_id === classId);
            const className = classItems[0]?.class_name ?? "";
            const summary = classStatuses.find((k) => k.id === classId);
            const classOverdue = summary?.overdue ?? 0;
            return (
              <div key={classId}>
                <p className="group-head">
                  {className}
                  <span className={`count${classOverdue > 0 ? " overdue" : " unlocked"}`}>
                    {" · "}
                    {classOverdue} overdue
                  </span>
                </p>
                <ul className="reward-list">
                  {classItems.map((assignment, i) => {
                    const max = Number(assignment.max_location);
                    const total = Number(assignment.total_locations);
                    const target = Number(assignment.pages ?? 0);
                    const done =
                      assignment.criteria_type === "finish_book"
                        ? total > 0 && max >= total - 1
                        : max >= target;
                    const overdue = !done && !!assignment.due_date && assignment.due_date < today;
                    const shown = goalProgressLabel(assignment.criteria_type, max, assignment.criteria_type === "finish_book" ? total : target);
                    const goalText =
                      assignment.criteria_type === "finish_book"
                        ? `Finish ${assignment.book_title}`
                        : `Read ${countText(target, "page")} in ${assignment.book_title}`;
                    const due = dueLabel(assignment.due_date, today, done);
                    const fill = assignment.criteria_type === "finish_book"
                      ? bookPercent(max, total)
                      : target > 0 ? Math.round((Math.min(max, target) / target) * 100) : 0;
                    return (
                      <li key={`${assignment.slug}-${assignment.title}-${i}`}>
                        {assignment.owned ? (
                          <Link href={`/kid/${kid.id}/book/${assignment.slug}`}>{assignment.title}</Link>
                        ) : (
                          <span>{assignment.title}</span>
                        )}
                        {" · "}
                        {goalText}
                        {!assignment.owned && (
                          Number(assignment.price_cents) > 0 && kid.can_self_purchase ? (
                            <>
                              {" · "}
                              <Link href={`/kid/${kid.id}/shop?q=${encodeURIComponent(assignment.book_title)}`}>
                                Get this book ({centsText(Number(assignment.price_cents))})
                              </Link>
                            </>
                          ) : (
                            <span className="muted">
                              {" · Not on your reader — ask a parent to add this book."}
                              {/* P422 (Matt, Dec 13): a teen with no linked parent is pointed to the Link to a parent card above. */}
                              {!kid.household_id && " No parent linked yet? Tap “Link to a parent” above first."}
                            </span>
                          )
                        )}
                        {due ? ` · ${due}` : ""}
                        {" — "}
                        <span className={done ? "unlocked" : overdue ? "overdue" : ""}>
                          {done ? "done" : shown}
                        </span>
                        {!done && (assignment.criteria_type === "finish_book" ? total > 0 : target > 0) && (
                          <>
                            <div
                              className="progress-bar"
                              style={{ marginTop: "0.25rem" }}
                              role="progressbar"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={fill}
                              aria-label="Assignment progress"
                            >
                              <div className="progress-fill" style={{ width: `${fill}%` }} />
                            </div>
                            <div style={{ display: "block", marginTop: "0.35rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      )}
      <div className="card">
        <h2>Rewards</h2>
        {rewards.length === 0 ? (
          <p className="muted">
            {kid.household_id
              ? "No rewards yet. A parent can add one from the Rewards page."
              : "No rewards yet. Rewards appear after a parent links this account with your link code."}
          </p>
        ) : (
          <>
            {visible.map((reward) => {
            const target =
              reward.criteria_type === "daily_streak"
                ? Number(reward.days ?? 0)
                : reward.criteria_type === "finish_book"
                  ? Number(progressByBook.get(reward.book_id ?? "")?.total_locations ?? 0)
                  : Number(reward.pages ?? 0);
            let current = 0;
            if (reward.criteria_type === "daily_streak") {
              const source = new Map<string, number>();
              for (const entry of log) {
                if (reward.scope === "any" || entry.book_id === reward.book_id) {
                  source.set(entry.day, (source.get(entry.day) ?? 0) + Number(entry.pages));
                }
              }
              current = streakEndingToday(source, today, Number(reward.pages ?? 0));
            } else if (reward.criteria_type === "finish_book") {
              current = Number(progressByBook.get(reward.book_id ?? "")?.max_location ?? 0);
            } else if (reward.scope === "any") {
              current = across;
            } else if (reward.mode === "read") {
              current = byBook.get(reward.book_id ?? "") ?? 0;
            } else {
              current = Number(progressByBook.get(reward.book_id ?? "")?.max_location ?? 0);
            }
            if (reward.mode === "read" || reward.scope === "any") {
              current = Math.max(0, current - Number(reward.pages_at_create ?? 0));
            }
            if (reward.criteria_type === "daily_streak" && reward.created_at) {
              const since = dayOfIn(timeZone, reward.created_at);
              const source = new Map<string, number>();
              for (const entry of log) {
                if (entry.day < since) continue;
                if (reward.scope === "any" || entry.book_id === reward.book_id) {
                  source.set(entry.day, (source.get(entry.day) ?? 0) + Number(entry.pages));
                }
              }
              current = streakEndingToday(source, today, Number(reward.pages ?? 0));
            }
            const shown = target > 0 ? Math.min(current, target) : current;
            const fill = reward.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((shown / target) * 100) : 0;
            const unlocked = reward.status === "unlocked";
            const fillClass = fill < 40 ? "low" : fill < 75 ? "mid" : "";
            return (
              <div key={reward.id} className={`reward-card${unlocked ? " unlocked" : ""}`}>
                <p className="reward-card-title">
                  {decodeEscapes(reward.face_value)}
                </p>
                <p className="reward-card-status muted" style={{ marginBottom: "0.35rem" }}>
                  {criteriaLabel(reward.criteria_type, reward.pages, reward.title, reward.scope, reward.mode, reward.days)}
                </p>
                <p className={unlocked ? "unlocked" : "muted"} style={{ margin: "0 0 0.2rem", fontSize: "0.85rem" }}>
                  {unlocked
                    ? `Unlocked ${dayOfIn(timeZone, reward.unlocked_at)}`
                    : reward.criteria_type === "finish_book"
                      ? goalProgressLabel("finish_book", current, target)
                      : `${shown} / ${target || "?"}`}
                </p>
                {!unlocked && target > 0 && (
                  <>
                    <div className="progress-bar">
                      <div className={`progress-fill ${fillClass}`} style={{ width: `${fill}%` }} />
                    </div>
                    <div style={{ display: "block", marginTop: "0.35rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                  </>
                )}
                {waitingOnDailyLimit(reward, passingCheck.has(reward.id), paidToday) && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>{KID_DAILY_LIMIT_MESSAGE}</p>
                )}
                {unlocked && reward.code && kid.show_reward_codes && (
                  <p style={{ margin: "0.45rem 0 0" }}>
                    {/^https?:\/\//.test(reward.code) ? (
                      <a className="btn" href={reward.code} target="_blank" rel="noopener noreferrer">Open gift card</a>
                    ) : (
                      <CopyCode code={reward.code} />
                    )}
                  </p>
                )}
                {unlocked && reward.release_status === "held" && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>{KID_HELD_MESSAGE}</p>
                )}
                {/* P427: with codes shown to the kid, say why a gift card isn't here yet (display only; held keeps its own line). */}
                {unlocked && kid.show_reward_codes && (reward.release_status === "ordering" || reward.release_status === "awaiting_funds") && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>Your gift card is on its way.</p>
                )}
                {unlocked && kid.show_reward_codes && (reward.release_status === "failed" || reward.release_status === "canceled") && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>Ask a parent about this reward.</p>
                )}
                {unlocked && !kid.show_reward_codes && reward.release_status !== "held" && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>Unlocked — ask a parent</p>
                )}
                {/* P340: only once the gift card is ready (or for a reward with no gift card); it just hides the card here.
                    P419: also when the gift card was canceled (rejected or its cost returned), which is final, so the card
                    no longer stays on the kid's list for good. */}
                {unlocked && (reward.release_status == null || reward.release_status === "pending" || (reward.release_status === "unmatched" && !!reward.code) || reward.release_status === "sent" || reward.release_status === "canceled") && (
                  <form action={hideReward.bind(null, kid.id, reward.id)} style={{ marginTop: "0.45rem" }}>
                    <button type="submit" className="btn btn-secondary btn-sm">Reward used</button>
                  </form>
                )}
              </div>
            );
          })}
                {hidden.length > 0 && (
                  <details style={{ marginTop: "0.75rem" }}>
                    <summary>Used rewards ({hidden.length})</summary>
                    {hidden.map((reward) => (
                      <div key={reward.id} className="reward-card unlocked" style={{ marginTop: "0.5rem" }}>
                        <p className="reward-card-title">{decodeEscapes(reward.face_value)}</p>
                        <p className="muted" style={{ margin: "0.2rem 0" }}>Unlocked {dayOfIn(timeZone, reward.unlocked_at)}</p>
                        {reward.code && kid.show_reward_codes && (
                          <p style={{ margin: "0.45rem 0 0" }}>
                            {/^https?:\/\//.test(reward.code) ? (
                              <a className="btn" href={reward.code} target="_blank" rel="noopener noreferrer">Open gift card</a>
                            ) : (
                              <CopyCode code={reward.code} />
                            )}
                          </p>
                        )}
                        <form action={unhideReward.bind(null, kid.id, reward.id)} style={{ marginTop: "0.45rem" }}>
                          <button type="submit" className="btn btn-secondary btn-sm">Show again</button>
                        </form>
                      </div>
                    ))}
                  </details>
                )}
            </>
        )}
      </div>
      <div className="card">
        <p style={{ display: "flex", alignItems: "baseline", gap: "1rem", flexWrap: "wrap" }}>
          <span className="section-head" style={{ margin: 0 }}>Books</span>
          {kid.can_self_purchase && (
            <Link href={`/kid/${kid.id}/shop`}>Shop for books</Link>
          )}
        </p>
        {books.length === 0 ? (
          <p>No books on your reader yet.</p>
        ) : (
          <ul className="reward-list">
            {books.map((book) => {
              const b = book as { slug: string; title: string; author: string; source: string; drm_required: boolean; shelf_source: string };
              const bookAssignments = assignments.filter((a) => a.slug === b.slug);
              const badge = sourceBadge(b.source, b.drm_required);
              return (
                <li key={b.slug}>
                  <Link href={`/kid/${kid.id}/book/${b.slug}`}>{b.title}</Link>
                  {b.author ? ` — ${b.author}` : ""}
                  {" · "}
                  <span className="muted" style={{ fontSize: "0.85rem" }}>{badge}</span>
                  {b.shelf_source === "class" && (
                    <span className="muted" style={{ fontSize: "0.85rem" }}>{" · From your class"}</span>
                  )}
                  {bookAssignments.length > 0 && (
                    <span>
                      {" · "}
                      {bookAssignments.map((assignment, i) => {
                        const max = Number(assignment.max_location);
                        const total = Number(assignment.total_locations);
                        const target = Number(assignment.pages ?? 0);
                        const done =
                          assignment.criteria_type === "finish_book"
                            ? total > 0 && max >= total - 1
                            : max >= target;
                        const overdue = !done && !!assignment.due_date && assignment.due_date < today;
                        const due = dueLabel(assignment.due_date, today, done);
                        return (
                          <span
                            key={`${assignment.class_name}-${assignment.title}-${i}`}
                            className={done ? "unlocked" : overdue ? "overdue" : ""}
                          >
                            {i > 0 ? ", " : ""}
                            {assignment.class_name}
                            {due ? ` · ${due}` : ""}
                          </span>
                        );
                      })}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {/* Game account request mothballed — re-enable for automated payouts
      <div className="card">
        <h2>Game account</h2>
        <p className="muted">Ask a parent to update where rewards are sent.</p>
      </div>
      */}
    
      <div className="card" style={{ marginTop: "1.5rem" }}>
        <h2 style={{ fontSize: "1.05rem" }}>Join a class</h2>
        <p className="muted">Enter the code your teacher gave you.</p>
        <form action={joinClassAsKid} style={{ marginTop: "0.4rem" }}>
          <input type="hidden" name="child_id" value={kid.id} />
          <input name="code" placeholder="Class code" aria-label="Class code" required maxLength={12} autoComplete="off" autoCapitalize="characters" style={{ marginRight: "0.4rem", padding: "0.25rem 0.45rem" }} />
          <SubmitButton pendingLabel="Joining…">Join</SubmitButton>
        </form>
      </div>
</main>
  );
}
