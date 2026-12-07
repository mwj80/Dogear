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
  if (path.includes("..") || path.includes("//") || path.includes("\\") || path.includes("@")) return home;
  return path;
}
