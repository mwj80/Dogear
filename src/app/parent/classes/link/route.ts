import { claimKid } from "@/app/kid/create/actions";

export const dynamic = "force-dynamic";

/**
 * P414: the parent's "Link a teen account" form posts here as a plain form (not a Next server action).
 * A server action's redirect is handled by the browser script as a client-side navigation back to the same page,
 * and after it the classes page could keep showing the old view without the "Linked!" banner. A plain POST gets a
 * normal 303 answer, so the browser loads /parent/classes?claim=... in full and the banner is always there.
 * The linking itself (code check, limits, time zone, books, email) is the unchanged claimKid action.
 */

/** redirect() throws an error whose digest is "NEXT_REDIRECT;<push|replace>;<url>;<status>;". Returns <url> or null. */
function redirectTarget(err: unknown): string | null {
  const digest = (err as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string" || !digest.startsWith("NEXT_REDIRECT;")) return null;
  const parts = digest.split(";");
  if (parts[1] !== "push" && parts[1] !== "replace") return null;
  const url = parts.slice(2, -2).join(";");
  return url || null;
}

export async function POST(req: Request) {
  // Only accept a submit that comes from this site (same check as the kid sign-out route).
  const origin = req.headers.get("origin");
  // P569: "Origin: null" (for example a form in a sandboxed iframe) is checked like any other origin and fails, so it gets 403.
  if (origin) {
    let ok = false;
    try {
      ok = new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
    } catch {
      ok = false;
    }
    if (!ok) return new Response("Forbidden", { status: 403 });
  }
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return new Response(null, { status: 303, headers: { location: "/parent/classes?claim=missing" } });
  }
  // claimKid always ends in redirect(). Turn that into a plain 303 with a relative Location, so the browser stays
  // on the host it used.
  try {
    await claimKid(formData);
  } catch (err) {
    const to = redirectTarget(err);
    if (to) {
      const location = to.startsWith("/") && !to.startsWith("//") ? to : new URL(to, "https://local.invalid").pathname + new URL(to, "https://local.invalid").search;
      return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
    }
    throw err;
  }
  return new Response(null, { status: 303, headers: { location: "/parent/classes" } });
}
