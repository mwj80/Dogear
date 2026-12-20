import { markReleaseSent } from "@/app/parent/kid/actions";

export const dynamic = "force-dynamic";

/**
 * P415: the parent dashboard's "Reward used" buttons post here as a plain form (not a Next server action).
 * A server action's redirect back to /parent is handled by the browser script as a client-side navigation, and the
 * dashboard could keep showing the old "Recent unlocks" list until a reload. A plain POST gets a normal 303 answer,
 * so the browser loads /parent again in full and shows the reward under "Used rewards" right away.
 * The change itself (who may mark it, the frozen-account refusal, used_at) is the unchanged markReleaseSent action.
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
    return new Response(null, { status: 303, headers: { location: "/parent" } });
  }
  // markReleaseSent always ends in redirect(). Turn that into a plain 303 with a relative Location.
  try {
    await markReleaseSent(formData);
  } catch (err) {
    const to = redirectTarget(err);
    if (to) {
      const u = new URL(to, "https://local.invalid");
      const location = to.startsWith("/") && !to.startsWith("//") ? to : u.pathname + u.search;
      return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
    }
    throw err;
  }
  return new Response(null, { status: 303, headers: { location: "/parent" } });
}
