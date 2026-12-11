/**
 * M6 Batch 2 (iOS v1, Matt Dec 10 2026, D2): the LitLoot iPhone app (Capacitor shell in mobile/) adds "LitLootApp/1"
 * to its user agent. When that marker is present the app hides funding and book buying, refuses those requests,
 * asks for a grown-up check before anything leaves the app, and opens outside links in Safari. Regular browsers
 * never carry the marker and see LitLoot exactly as before. Safe to import from server and client code.
 */
export const APP_UA_PATTERN = /\bLitLootApp\/\d+/;

/** Plain, neutral note shown in the app instead of funding and book buying: no link, button or price (App Store 3.1.1). */
export const APP_STORE_NOTE = "Manage your LitLoot balance and books at litloot.us.";

/** Where the app is sent instead of a funding or book-buying page. */
export const APP_NOTE_PATH = "/app-note";

export function isAppUserAgent(ua: string | null | undefined): boolean {
  return typeof ua === "string" && APP_UA_PATTERN.test(ua);
}

/** Client side: true inside the LitLoot app. Always false on the server and in regular browsers. */
export function inAppClient(): boolean {
  return typeof navigator !== "undefined" && isAppUserAgent(navigator.userAgent);
}

/** Pages the app may not open (funding, and the kids' book shop). Paths only; checked in middleware.
 *  The parent shop stays open in the app: it shows only free family books there (or the note when none are left). */
export function isAppBlockedPath(pathname: string): boolean {
  return /^\/parent\/funds(\/|$)/.test(pathname) || /^\/kid\/[^/]+\/shop(\/|$)/.test(pathname);
}

/** Pages that need a grown-up check before the app opens them (account deletion). */
export function isAppGatedPath(pathname: string): boolean {
  return /^\/parent\/delete(\/|$)/.test(pathname) || /^\/kid\/[^/]+\/delete(\/|$)/.test(pathname) || /^\/delete-account(\/|$)/.test(pathname);
}

/** Inline script for <head>: marks <html data-litloot-app> before first paint so CSS can hide web-only parts. */
export const APP_MARK_SCRIPT = `(function(){try{if(/\\bLitLootApp\\/\\d+/.test(navigator.userAgent))document.documentElement.setAttribute("data-litloot-app","1")}catch(e){}})();`;
