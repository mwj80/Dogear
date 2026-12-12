import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";
import { RegisterSW } from "./register-sw";
import OfflineBanner from "./offline-banner";
import { Splash } from "./splash";
import { SPLASH_IMAGES } from "./splash-images";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.litloot.us"),
  title: {
    default: "LitLoot",
    template: "%s · LitLoot"
  },
  description: "Read pages. Earn loot.",
  // P265: installed-app launch screen (iOS launch images: the logo centred on the brand red) and standalone mode.
  appleWebApp: { capable: true, title: "LitLoot", statusBarStyle: "default", startupImage: SPLASH_IMAGES },
  // P356: the home-screen icon on iPhone and iPad. Before, there was no apple-touch-icon link, so "Add to Home Screen" and
  // Safari bookmarks asked for /apple-touch-icon.png (a 404) and showed a page snapshot instead of the L logo.
  // Setting icons here replaces the automatic ones from src/app, so the two existing tab icons are listed again.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "32x32", type: "image/x-icon" },
      { url: "/icon.png", sizes: "1500x1500", type: "image/png" }
    ],
    apple: [{ url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }]
  },
  openGraph: {
    title: "LitLoot",
    description: "Read pages. Earn loot.",
    siteName: "LitLoot"
  }
};

const localization = {
  signIn: {
    start: {
      title: "Sign in to LitLoot",
      subtitle: "Welcome back"
    }
  },
  signUp: {
    start: {
      title: "Create your LitLoot account",
      subtitle: "Read pages. Earn loot."
    }
  }
};

export default function RootLayout({
  children
}: {
  children: React.ReactNode;
}) {
  const clerkKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const body = (
    <html lang="en">
      {/* P265: iOS home-screen apps open standalone (Next writes only the generic mobile-web-app-capable). */}
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <body>
        <Splash />
        <OfflineBanner />
        {children}
        <footer style={{ textAlign: "center", padding: "1.5rem 1rem", fontSize: "0.85rem" }}>
          <a href="/privacy" style={{ marginRight: "1rem" }}>Privacy</a>
          <a href="/terms" style={{ marginRight: "1rem" }}>Terms</a>
          <a href="/support" style={{ marginRight: "1rem" }}>Support</a>
        </footer>
        <RegisterSW />
      </body>
    </html>
  );
  if (!clerkKey) return body;
  return (
    <ClerkProvider
      // P261: sign-out goes through /signed-out, which removes the books stored in this browser.
      afterSignOutUrl="/signed-out"
      localization={localization}
      appearance={{
        variables: {
          colorPrimary: "#b71c1c",
          colorText: "#111",
          fontFamily: "system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
        },
        layout: {
          logoLinkUrl: "/",
          helpPageUrl: "https://litloot.us",
          unsafe_disableDevelopmentModeWarnings: true
        }
      }}
    >
      {body}
    </ClerkProvider>
  );
}
