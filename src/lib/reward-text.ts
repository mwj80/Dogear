// Shared reward display text (P533: was copied into several pages).
import { countText, pagesText } from "./goal-pages";

// Turns literal "\uXXXX" escapes saved in a reward label into the real character (e.g. "\u2192" -> "→").
export function decodeEscapes(s: string) {
  if (!s) return s;
  return s.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

// Parent-facing goal wording (dashboard and reward form).
export function criteriaLabel(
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
  const read = mode === "read" || scope === "any";
  if (scope === "any") {
    return pages ? `reading ${pagesText(Number(pages))} in any book` : "reading pages in any book";
  }
  if (type === "finish_book") return `finishing ${title}`;
  if (read && pages) return `reading ${pagesText(Number(pages))} in ${title}`;
  if (pages) return `reaching page ${pages} in ${title}`;
  return `finishing ${title}`;
}
