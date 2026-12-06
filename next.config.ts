import type { NextConfig } from "next";

const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://js.stripe.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net",
  // epub.js loads each book chapter's stylesheet from a blob: URL inside the reader's iframe.
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob: https://img.clerk.com https://gutenberg.pglaf.org https://www.gutenberg.org",
  "font-src 'self' data: blob:",
  "connect-src 'self' data: blob: https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://api.stripe.com https://checkout.stripe.com",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "frame-src 'self' blob: https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://js.stripe.com https://checkout.stripe.com",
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
        { key: "Content-Security-Policy-Report-Only", value: csp },
      ],
    },
  ],
};

export default nextConfig;
