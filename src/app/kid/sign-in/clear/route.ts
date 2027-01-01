import { redirect } from "next/navigation";
import { clearKidSession, readKidSession } from "@/lib/kid-auth";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";

// GET used to sign the kid out. A link or image on another site could do that.
// GET now only cleans up a stale cookie (the kid no longer exists, which is what
// the internal redirects need). For a live session it shows a confirm button
// that signs out with POST.
export async function GET() {
  const session = await readKidSession();
  if (session && isUuid(session)) {
    const rows = await sql()`SELECT 1 FROM children WHERE id = ${session}::uuid LIMIT 1`;
    if (rows[0]) {
      const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Sign out</title></head><body style="font-family:system-ui,sans-serif;max-width:28rem;margin:4rem auto;padding:0 1rem"><p><a href="/kid/${session}" style="display:inline-flex;align-items:center;min-height:44px"><span><span aria-hidden="true">←</span> Back to Kid Home</span></a></p><h1>Sign out?</h1><form method="post" action="/kid/sign-in/clear"><button type="submit" style="font-size:1.1rem;padding:.6rem 1.2rem">Sign out</button></form></body></html>`;
      return new Response(html, {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }
      });
    }
  }
  await clearKidSession();
  // P261: through /signed-out, which removes the books stored in this browser.
  redirect("/signed-out?to=kid");
}

export async function POST(req: Request) {
  // Only accept a sign-out that comes from this site.
  // P569: "Origin: null" is not a URL, so it fails the check below and gets 403; stated explicitly for clarity.
  if (req.headers.get("origin") === "null") return new Response("Forbidden", { status: 403 });
  const origin = req.headers.get("origin");
  if (origin) {
    let ok = false;
    try {
      ok = new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
    } catch {
      ok = false;
    }
    if (!ok) return new Response("Forbidden", { status: 403 });
  }
  await clearKidSession();
  const base = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const proto = req.headers.get("x-forwarded-proto") ?? "https";
  const target = base ? `${proto}://${base}/signed-out?to=kid` : "/signed-out?to=kid";
  return new Response(null, { status: 303, headers: { location: target } });
}
