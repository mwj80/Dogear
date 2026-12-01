import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = "https://app.litloot.us";
  return ["/", "/privacy", "/terms", "/support", "/delete-account"].map((path) => ({
    url: base + path,
    lastModified: new Date(),
  }));
}
