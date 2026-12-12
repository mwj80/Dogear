/**
 * P155: after a kid signs in, only send them to their own pages.
 * A next= value that merely started with /kid/<id> used to be accepted, so
 * /kid/<id>/../../parent (and similar) would send the browser elsewhere on the site.
 */
export function safeKidPath(childId: string, next: string) {
  const home = `/kid/${childId}`;
  if (!next) return home;
  let path = next;
  try {
    path = decodeURIComponent(next);
  } catch {
    return home;
  }
  if (path !== home && !path.startsWith(`${home}/`)) return home;
  // P399: a second round of encoding (%252e%252e) decodes to %2e%2e, which a browser reads as ".." when it follows the
  // redirect, so a "%" left after decoding is refused too.
  if (path.includes("..") || path.includes("//") || path.includes("\\") || path.includes("@") || path.includes("%")) return home;
  return path;
}

/**
 * P316: a signed-out kid who opens a book link (/kid/<id>/book/<slug>) used to be sent back to their dashboard after
 * signing in. Only a book page of that kid is carried through sign-in: same site, relative, exactly
 * /kid/<uuid>/book/<slug> with a plain slug. Anything else (absolute address, //host, backslash, "..", @, query,
 * another kid's path, /parent, ...) gives "" and the usual dashboard.
 */
// P360: the kid's shop (/kid/<uuid>/shop, exactly) is carried the same way; before, a signed-out kid opening the shop
// landed on the dashboard after signing in.
const BOOK_PATH = /^\/kid\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(?:book\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}|shop)$/i;

/** The book path in `raw` if it is a safe book page address (of any kid), else "". Used to carry `next` between the
 *  sign-in forms; who may follow it is still decided by safeKidPath once the kid is known. */
export function carriedBookPath(raw: unknown) {
  const p = typeof raw === "string" ? raw : "";
  if (!p || p.length > 200) return "";
  if (p.includes("..") || p.includes("//") || p.includes("\\") || p.includes("@") || p.includes("%")) return "";
  return BOOK_PATH.test(p) ? p : "";
}

/** "&next=<encoded path>" for a sign-in address that already has a query, or "" with nothing to carry. */
export function carriedNextQuery(raw: unknown) {
  const p = carriedBookPath(raw);
  return p ? `&next=${encodeURIComponent(p)}` : "";
}

/** The sign-in address for a kid who has no session: carries the requested book page only when it belongs to this kid. */
export function kidSignInUrl(childId: string, requestedPath: unknown) {
  const p = carriedBookPath(requestedPath);
  const own = `/kid/${childId.toLowerCase()}/`;
  const dest = p && (p.toLowerCase().startsWith(own + "book/") || p.toLowerCase() === own + "shop") ? p : `/kid/${childId}`;
  return `/kid/sign-in?next=${encodeURIComponent(dest)}`;
}
