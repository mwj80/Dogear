/**
 * P184: text a teacher chose (a class name) is shown to parents in a notice and an email. Make it
 * one short plain line: control characters, line and paragraph separators and invisible format
 * characters (zero-width, direction marks) go, runs of white space become one space, the curly
 * quotes the sentence is wrapped in become straight single quotes, and it is cut to a cap so the
 * name cannot carry a second sentence or a fake message.
 * P248: a kid's own display name is cleaned the same way before it goes into a parent notice or email.
 */
export const NOTICE_NAME_MAX = 40;

export function noticeName(raw: unknown, max = NOTICE_NAME_MAX, fallback = "a class") {
  const s = String(raw ?? "")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029\u0085]/gu, " ")
    .replace(/[“”]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(s);
  const cut = chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
  return cut || fallback;
}

export function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
