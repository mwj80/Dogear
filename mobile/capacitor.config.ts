import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "us.litloot.app",
  appName: "LitLoot",
  webDir: "www",
  server: {
    // Load the live app at the custom domain.
    url: "https://app.litloot.us",
    cleartext: false,
    allowNavigation: [
      "dogear-iota.vercel.app",
      "*.vercel.app",
      "litloot.us",
      "*.litloot.us",
      "accounts.clerk.dev",
      "*.clerk.accounts.dev",
      "checkout.stripe.com",
      "*.stripe.com",
      "testflight.tremendous.com",
      "*.tremendous.com"
    ]
  },
  plugins: {
    Browser: {
      // Used later for reward links (SFSafariViewController / Chrome Custom Tabs)
    }
  }
};

export default config;
