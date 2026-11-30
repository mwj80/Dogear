import type { Metadata } from "next";
import { ClerkProvider } from "@clerk/nextjs";
import "./globals.css";
import { RegisterSW } from "./register-sw";
import OfflineBanner from "./offline-banner";

export const metadata: Metadata = {
  metadataBase: new URL("https://app.litloot.us"),
  title: {
    default: "LitLoot",
    template: "%s · LitLoot"
  },
  description: "Read pages. Earn loot.",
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
  return (
    <ClerkProvider
      localization={localization}
      appearance={{
        variables: {
          colorPrimary: "#1565c0",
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
      <html lang="en">
        <body>
          <OfflineBanner />
          {children}
          <footer style={{ textAlign: "center", padding: "1.5rem 1rem", fontSize: "0.85rem" }}>
            <a href="/privacy" style={{ marginRight: "1rem" }}>Privacy</a>
            <a href="/terms">Terms</a>
          </footer>
          <RegisterSW />
        </body>
      </html>
    </ClerkProvider>
  );
}
