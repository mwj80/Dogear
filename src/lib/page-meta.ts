import type { Metadata } from "next";

/**
 * P354: the five public pages (home, privacy, terms, support, delete account) each name themselves as their own canonical
 * address and share link (og:url). Before, the root layout set canonical "/" and og:url to the home page for EVERY page,
 * so search engines were told privacy, terms, support and delete-account were copies of the home page.
 */
const SITE = "https://app.litloot.us";
const DESCRIPTION = "Read pages. Earn loot.";

export function publicPageMetadata(path: "/" | "/privacy" | "/terms" | "/support" | "/delete-account", title: string | { absolute: string }): Metadata {
  const shown = typeof title === "string" ? `${title} · LitLoot` : title.absolute;
  return {
    title,
    alternates: { canonical: path },
    openGraph: { title: shown, description: DESCRIPTION, url: SITE + (path === "/" ? "" : path), siteName: "LitLoot" }
  };
}
