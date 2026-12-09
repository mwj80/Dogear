/** Calendar day in America/New_York, as YYYY-MM-DD. offsetDays is from today. */
export function etDay(offsetDays = 0) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York"
  }).format(new Date());
  if (!offsetDays) return today;
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
}

/** Step a YYYY-MM-DD string by whole days. */
export function shiftDay(day: string, delta: number) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

export function weekdayOf(day: string) {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

/** New York calendar day for a Postgres timestamptz text such as "2026-12-04 03:53:07.655+00". */
export function etDayOf(ts: string | null | undefined) {
  if (!ts) return "";
  const iso = ts.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return ts.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(date);
}


/** P186: reading days follow the family's time zone. Payout day boundaries stay America/New_York. */
export const DEFAULT_TIME_ZONE = "America/New_York";

/** An IANA zone name Intl accepts (and so can format), else America/New_York. */
export function safeTimeZone(tz: unknown): string {
  if (typeof tz !== "string" || !tz || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** Calendar day in the given time zone, as YYYY-MM-DD. offsetDays is from today. */
export function dayIn(tz: string, offsetDays = 0) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: safeTimeZone(tz) }).format(new Date());
  return offsetDays ? shiftDay(today, offsetDays) : today;
}

/** Calendar day in the given time zone for a Postgres timestamptz text. */
export function dayOfIn(tz: string, ts: string | null | undefined) {
  if (!ts) return "";
  const iso = ts.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return ts.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", { timeZone: safeTimeZone(tz) }).format(date);
}
