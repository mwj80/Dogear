import { NextResponse } from "next/server";
import type { NextFetchEvent, NextRequest } from "next/server";
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { APP_NOTE_PATH, isAppBlockedPath, isAppUserAgent } from "@/lib/app-shell";

const isProtectedRoute = createRouteMatcher(["/parent(.*)", "/teacher(.*)", "/role(.*)", "/admin(.*)"]);

const clerk = clerkMiddleware(async (auth, req) => {
  if (isProtectedRoute(req)) {
    await auth.protect();
  }
});

/**
 * P128: a __session cookie that looks like a token but is malformed (or from another Clerk instance)
 * made Clerk's middleware THROW, so every page and API route answered 500 (MIDDLEWARE_INVOCATION_FAILED)
 * for that browser until the cookie was cleared by hand. No access was ever granted; it was a lock-out
 * of that one browser. If the middleware throws and the request carried a __session cookie, drop the
 * cookie and send the browser back to the same URL once; it then arrives signed out and is handled
 * normally (protected pages ask it to sign in). With no cookie to blame the error is rethrown as before
 * (fail closed: a protected page is never served because the check failed, and there is no redirect loop).
 */
export default async function middleware(req: NextRequest, evt: NextFetchEvent) {
  // M6 Batch 2 (D2): inside the LitLoot iPhone app, funding and book-buying pages are not offered. A page load goes
  // to the neutral note; anything else (a form post or server action to those pages) is refused with 403 before
  // any page code runs, so no Stripe session can be created. Regular browsers never carry the marker.
  if (isAppUserAgent(req.headers.get("user-agent")) && isAppBlockedPath(req.nextUrl.pathname)) {
    if (req.method === "GET" || req.method === "HEAD") {
      return NextResponse.redirect(new URL(APP_NOTE_PATH, req.url), 307);
    }
    return new NextResponse("Not available in the LitLoot app.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  try {
    return await clerk(req, evt);
  } catch (err) {
    // __lit_mw marks a retry already made in the last 30 s: if the cookie could not be cleared, stop here.
    if (!req.cookies.has("__session") || req.cookies.has("__lit_mw")) throw err;
    console.error("clerk middleware failed; clearing the __session cookie", err instanceof Error ? err.message : err);
    const res = NextResponse.redirect(req.nextUrl, 303);
    res.cookies.set("__session", "", { path: "/", maxAge: 0 });
    res.cookies.set("__lit_mw", "1", { path: "/", maxAge: 30, httpOnly: true, sameSite: "lax" });
    return res;
  }
}

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)"
  ]
};
