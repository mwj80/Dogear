import type { NextConfig } from "next";

// P228: enforced (was report-only). 'unsafe-inline' for scripts stays: Next.js writes inline scripts and this policy
// does not use nonces. Clerk needs its frontend API, img.clerk.com, clerk-telemetry.com and Cloudflare's bot check
// (challenges.cloudflare.com) on sign-up; the reader loads JSZip and epub.js from cdnjs / jsDelivr (with SRI).
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://challenges.cloudflare.com https://js.stripe.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
  // epub.js loads each book chapter's stylesheet from a blob: URL inside the reader's iframe.
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob: https://img.clerk.com https://gutenberg.pglaf.org https://www.gutenberg.org",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob: https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://clerk-telemetry.com https://challenges.cloudflare.com https://api.stripe.com https://checkout.stripe.com",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' blob: https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://challenges.cloudflare.com https://js.stripe.com https://checkout.stripe.com",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  headers: async () => [
    {
      source: "/(.*)",
      headers: [
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Content-Security-Policy", value: csp },
      ],
    },
  ],
};

export default nextConfig;
