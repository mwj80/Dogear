import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";
import { RegisterSW } from "./register-sw";
import OfflineBanner from "./offline-banner";
import { Splash } from "./splash";
import { SPLASH_IMAGES } from "./splash-images";
import { AppGate } from "./app-gate";
import { APP_MARK_SCRIPT } from "@/lib/app-shell";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.litloot.us"),
  title: {
    default: "LitLoot",
    template: "%s · LitLoot"
  },
  description: "Read pages. Earn loot.",
  // P265: installed-app launch screen (iOS launch images: the logo centred on the brand red) and standalone mode.
  appleWebApp: { capable: true, title: "LitLoot", statusBarStyle: "default", startupImage: SPLASH_IMAGES },
  alternates: { canonical: "/" },
  openGraph: {
    title: "LitLoot",
    description: "Read pages. Earn loot.",
    url: "https://app.litloot.us",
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
    <html lang="en" suppressHydrationWarning>
      {/* P265: iOS home-screen apps open standalone (Next writes only the generic mobile-web-app-capable). */}
      <meta name="apple-mobile-web-app-capable" content="yes" />
      {/* M6 Batch 2: marks the page as running in the LitLoot iPhone app before first paint (no-op in browsers). */}
      <script dangerouslySetInnerHTML={{ __html: APP_MARK_SCRIPT }} />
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
        <AppGate />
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
