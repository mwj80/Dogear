import type { NextConfig } from "next";

// P228: enforced (was report-only). 'unsafe-inline' for scripts stays: Next.js writes inline scripts and this policy
// does not use nonces. Clerk needs its frontend API, img.clerk.com, clerk-telemetry.com and Cloudflare's bot check
// (challenges.cloudflare.com) on sign-up, and its abuse protection hosts (*.protect.clerk.com, served on non-443 ports, hence :*); the reader loads JSZip and epub.js from cdnjs / jsDelivr (with SRI).
// P260: only those two exact files are allowed from the CDNs (was all of cdnjs.cloudflare.com and cdn.jsdelivr.net,
// which serve any npm/GitHub file). They must match JSZIP_URL / EPUBJS_URL in the kid reader.tsx: change both together.
const csp = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://challenges.cloudflare.com https://js.stripe.com https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js https://cdn.jsdelivr.net/npm/epubjs@0.3.93/dist/epub.min.js",
  // epub.js loads each book chapter's stylesheet from a blob: URL inside the reader's iframe.
  "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' data: blob: https://img.clerk.com https://gutenberg.pglaf.org https://www.gutenberg.org",
  "font-src 'self' data: blob:",
  // P263: the service worker (which gets this same policy) keeps a copy of the two reader libraries for offline use,
  // so it may fetch exactly those two files.
  "connect-src 'self' data: blob: https://*.clerk.accounts.dev https://clerk.litloot.us https://*.clerk.com https://clerk-telemetry.com https://*.protect.clerk.com:* https://challenges.cloudflare.com https://api.stripe.com https://checkout.stripe.com https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js https://cdn.jsdelivr.net/npm/epubjs@0.3.93/dist/epub.min.js",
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
