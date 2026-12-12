import type { MetadataRoute } from "next";

/**
 * P352: lastmod used to be "right now" for every page on every build, which tells search engines nothing and makes the
 * sitemap different on every deploy. Each page now carries the day its content last changed (from the git history of
 * its page file), so the sitemap is the same on every deploy until a page really changes.
 * When one of these pages is edited, change its date here in the same commit.
 */
const PAGES: [path: string, lastModified: string][] = [
  ["/", "2026-12-12T02:44:02Z"],
  ["/privacy", "2026-12-12T02:42:38Z"],
  ["/terms", "2026-12-12T02:42:38Z"],
  ["/support", "2026-12-12T02:42:38Z"],
  ["/delete-account", "2026-12-12T02:44:02Z"]
];

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://app.litloot.us";
  return PAGES.map(([path, lastModified]) => ({
    url: base + path,
    lastModified
  }));
}
