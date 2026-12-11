import { NextResponse } from "next/server";
import type { NextFetchEvent, NextRequest } from "next/server";
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { carriedBookPath } from "@/lib/kid-path";

const isProtectedRoute = createRouteMatcher(["/parent(.*)", "/teacher(.*)", "/role(.*)", "/admin(.*)"]);

/** P316: for /kid/... requests only, hand the pages one request header, x-lit-kid-path, holding the path when (and only
 *  when) it is a kid's book page. A header sent by the browser is dropped first. kid-auth uses it to send a signed-out
 *  kid back to the book after sign-in. Any other request is passed on exactly as before. */
function kidPathResponse(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (!path.startsWith("/kid/")) return undefined;
  const headers = new Headers(req.headers);
  headers.delete("x-lit-kid-path");
  const book = carriedBookPath(path);
  if (book) headers.set("x-lit-kid-path", book);
  return NextResponse.next({ request: { headers } });
}

const clerk = clerkMiddleware(async (auth, req) => {
  if (isProtectedRoute(req)) {
    await auth.protect();
  }
  return kidPathResponse(req);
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
