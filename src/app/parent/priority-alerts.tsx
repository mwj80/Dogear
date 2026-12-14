import Link from "next/link";
import { sql } from "@/lib/db";
import { AlertBookButton } from "./alert-book-button";
import { centsText } from "@/lib/book-pricing";

export type BookAction = {
  childId: string;
  bookId: string;
  priceCents: number;
  kidName: string;
  bookTitle: string;
  returnTo: string;
};

export type Alert = {
  id: string;
  text: string;
  href?: string;
  linkLabel?: string;
  overdue?: boolean;
  book?: BookAction;
};

export function PriorityAlerts({ alerts }: { alerts: Alert[] }) {
  if (!alerts.length) return null;
  return (
    <div className="card" style={{ borderLeft: "4px solid #c47b1a" }}>
      <h2 style={{ marginTop: 0 }}>Needs attention</h2>
      <ul className="reward-list">
        {alerts.map((alert) => (
          <li key={alert.id} className={alert.overdue ? "overdue" : undefined}>
            {alert.text}
            {alert.book ? (
              <>
                {" "}
                <AlertBookButton {...alert.book} />
              </>
            ) : alert.href ? (
              <>
                {" "}
                <Link href={alert.href} className="alert-link">{alert.linkLabel}</Link>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

type Missing = {
  child_id: string;
  book_id: string;
  display_name: string;
  class_name: string;
  book_title: string;
  price_cents: number;
  drm_required: boolean;
  license_status: string;
  due_date: string | null;
};

/** Assigned books this household's kids don't have yet. One row per kid and book. */
export async function missingBookAlerts(householdId: string, childId?: string): Promise<Missing[]> {
  const db = sql();
  return (await db`
    SELECT DISTINCT ON (c.id, b.id)
           c.id::text AS child_id, b.id::text AS book_id,
           c.display_name, cl.name AS class_name,
           b.title AS book_title, b.price_cents,
           COALESCE(b.drm_required, false) AS drm_required,
           COALESCE(b.license_status, 'available') AS license_status,
           a.due_date::text AS due_date
    FROM children c
    JOIN enrollments e ON e.child_id = c.id
    JOIN classes cl ON cl.id = e.class_id
    JOIN assignments a ON a.class_id = cl.id
    JOIN books b ON b.id = a.book_id
    WHERE c.household_id = ${householdId}::uuid
      AND (${childId ?? null}::uuid IS NULL OR c.id = ${childId ?? null}::uuid)
      AND NOT EXISTS (
        SELECT 1 FROM kid_books kb
        WHERE kb.child_id = c.id AND kb.book_id = a.book_id
      )
      -- P238: assigned books are given to the students (free), so only a book LitLoot cannot give is an alert.
      AND (COALESCE(b.drm_required, false) OR COALESCE(b.license_status, 'available') <> 'available')
    ORDER BY c.id, b.id, a.due_date NULLS LAST
  `) as Missing[];
}

export function bookAlert(row: Missing, today: string, potCents: number, returnTo: string): Alert {
  const overdue = !!row.due_date && row.due_date < today;
  const due = row.due_date ? ` (due ${row.due_date})` : "";
  const available = !row.drm_required && row.license_status === "available";
  if (available) {
    const cents = Number(row.price_cents);
    const base = {
      // P444: the id (React key) used the kid name and book title, so two kids with the same name who need the same
      // book shared one key. Use the kid and book ids, which are unique per alert (same idea as P441).
      id: `book-${row.child_id}-${row.book_id}`,
      text: `${row.display_name} needs ${row.book_title} for ${row.class_name}${due}.`,
      overdue
    };
    if (cents > 0 && potCents < cents) {
      return {
        ...base,
        href: "/parent/funds",
        // P457 (Matt, Dec 14): prices under $1 read as cents (50¢), like the shop (P456).
        linkLabel: `Add funds to buy (${centsText(cents)})`
      };
    }
    return {
      ...base,
      book: {
        childId: row.child_id,
        bookId: row.book_id,
        priceCents: cents,
        kidName: row.display_name,
        bookTitle: row.book_title,
        returnTo
      }
    };
  }
  return {
    id: `book-${row.child_id}-${row.book_id}`,
    text: `${row.display_name} needs ${row.book_title} for ${row.class_name}, but it isn't available in the LitLoot catalog. Check with the teacher.`,
    overdue
  };
}
