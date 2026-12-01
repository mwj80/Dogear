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
