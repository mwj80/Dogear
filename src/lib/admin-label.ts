/**
 * P405: the admin page's "Last updated" time for the markup rate. The database value is a UTC timestamp; the page used to
 * print its first 16 characters ("2026-12-12 18:47"), five hours ahead of the wall clock with no zone named, while every
 * other time on /admin is shown in New York time with "ET". Same style as those: "Dec 12, 1:47 PM ET".
 * A value that is not a date falls back to the old text so nothing is ever hidden.
 */
export function updatedLabel(value: string | Date | null): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) {
    const iso = String(value);
    return iso.slice(0, 16).replace("T", " ");
  }
  return (
    date.toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) +
    " ET"
  );
}
