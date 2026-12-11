import type { CapacitorConfig } from "@capacitor/cli";

/**
 * LitLoot native shell (Capacitor 8). The app is the live web app at https://app.litloot.us inside a WebView.
 *
 * Navigation rule (Capacitor): a link or redirect that leaves these hosts in the main frame is cancelled and opened
 * in the system browser instead (Stripe Checkout, Tremendous gift-card pages, litloot.us, mailto: ...). Pages inside
 * iframes (Cloudflare bot check, Stripe.js) are not affected. Keep this list SHORT and keep it in step with
 * WKAppBoundDomains in ios/App/App/Info.plist.
 *
 * Why these hosts:
 *   app.litloot.us      the app itself (also the server.url host)
 *   clerk.litloot.us    Clerk's frontend API: Clerk's handshake redirect navigates the main frame here and back
 *   accounts.litloot.us Clerk's account-portal host (only used if Clerk ever redirects there)
 */
const config: CapacitorConfig = {
  appId: "us.litloot.app",
  appName: "LitLoot",
  webDir: "www",
  // The web app sees "LitLootApp/1" in its user agent when it runs in this shell (used to hide funding and
  // book-buying screens in the iPhone app, and for the parental gate). Bump the number if the shell's behaviour changes.
  appendUserAgent: "LitLootApp/1",
  server: {
    url: "https://app.litloot.us",
    cleartext: false,
    allowNavigation: ["app.litloot.us", "clerk.litloot.us", "accounts.litloot.us"],
    // Shown (from www/) when the first page cannot be loaded, e.g. no connection at launch.
    errorPath: "offline.html"
  },
  ios: {
    // Keep the page out from under the status bar, notch and home indicator.
    contentInset: "always",
    // Brand red, matches the web launch screen and the app header; shows in the safe-area strips.
    backgroundColor: "#d91c22",
    // Needed together with WKAppBoundDomains (Info.plist): lets the page register its service worker (offline
    // reading) and keeps Capacitor's bridge working. See README.
    limitsNavigationsToAppBoundDomains: true,
    allowsLinkPreview: false,
    webContentsDebuggingEnabled: false,
    preferredContentMode: "mobile"
  },
  android: {
    backgroundColor: "#d91c22",
    webContentsDebuggingEnabled: false
  },
  plugins: {
    Browser: {
      // Reward links are opened with the Browser plugin (SFSafariViewController / Chrome Custom Tabs).
    }
  }
};

export default config;
