/**
 * P314: one line of text typed into a form or a search box. Tabs and line breaks become a space, and every other
 * control character (NUL, escape, DEL, ...) is removed, then the ends are trimmed. Postgres refuses any text that
 * holds a NUL character, so a name with one used to end on the generic error page instead of being saved or
 * refused politely. Callers still apply their own length limits.
 */
export function oneLine(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\t\n\r\v\f]+/g, " ")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
}
