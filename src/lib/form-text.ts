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

/** P394: the first n characters of a text, same as text.slice(0, n), except it never cuts an emoji (or any other
 *  character stored as a surrogate pair) in half. A half emoji is not valid text: it was saved as a broken character
 *  or refused by the database when an emoji sat on the last allowed place of a name or title. */
export function clip(text: string, n: number): string {
  if (text.length <= n) return text;
  const last = text.charCodeAt(n - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? n - 1 : n);
}
