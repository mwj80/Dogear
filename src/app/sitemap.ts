import type { MetadataRoute } from "next";

/**
 * P352: lastmod used to be "right now" for every page on every build, which tells search engines nothing and makes the
 * sitemap different on every deploy. Each page now carries the day its content last changed (from the git history of
 * its page file), so the sitemap is the same on every deploy until a page really changes.
 * When one of these pages is edited, change its date here in the same commit.
 */
const PAGES: [path: string, lastModified: string][] = [
  ["/", "2026-12-11T15:43:07Z"],
  ["/privacy", "2026-12-11T16:10:42Z"],
  ["/terms", "2026-12-11T22:59:16Z"],
  ["/support", "2026-12-11T23:12:07Z"],
  ["/delete-account", "2026-12-11T20:55:12Z"]
];

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://app.litloot.us";
  return PAGES.map(([path, lastModified]) => ({
    url: base + path,
    lastModified
  }));
}
