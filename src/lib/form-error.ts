import { createHmac, timingSafeEqual } from "node:crypto";
import { redirect } from "next/navigation";

/**
 * P194: form errors travel in the URL (?error=<message>), so anyone could link a parent or teacher to
 * a LitLoot page with made-up text in that slot. Every message LitLoot itself sends back is now signed
 * (?es=<time>.<mac>, HMAC with the server secret), and pages show ?error= only when the signature
 * matches and is under ERROR_MAX_AGE_SECONDS old. Unknown or unsigned text is ignored.
 */
const ERROR_MAX_AGE_SECONDS = 15 * 60;

function secret() {
  return process.env.KID_AUTH_SECRET || "";
}

function mac(message: string, ts: number) {
  return createHmac("sha256", `formerror:${secret()}`).update(`${ts}|${message}`).digest("hex").slice(0, 32);
}

/** The ?es= value for a message LitLoot sends back to a form. */
export function errorSig(message: string, now = Date.now()) {
  const ts = Math.floor(now / 1000);
  return `${ts}.${mac(message, ts)}`;
}

/** "error=<message>&es=<sig>" for a redirect URL. */
export function errorQuery(message: string) {
  return `error=${encodeURIComponent(message)}&es=${errorSig(message)}`;
}

/** Add the signature to a URL that already carries ?error=. */
export function signErrorUrl(url: string) {
  const hashAt = url.indexOf("#");
  const base = hashAt >= 0 ? url.slice(0, hashAt) : url;
  const hash = hashAt >= 0 ? url.slice(hashAt) : "";
  const qAt = base.indexOf("?");
  if (qAt < 0) return url;
  const q = new URLSearchParams(base.slice(qAt + 1));
  const message = q.get("error");
  if (message === null) return url;
  q.set("es", errorSig(message));
  return `${base.slice(0, qAt)}?${q.toString()}${hash}`;
}

/** Send the user back to the form with an inline message instead of the crash page. */
export function fail(path: string, message: string): never {
  redirect(`${path}?${errorQuery(message)}`);
}

const first = (v: unknown) => (Array.isArray(v) ? v[0] : v);

/** The ?error= text to show, or "" when it was not sent by LitLoot (bad, missing or old signature). */
export function shownError(error: unknown, sig: unknown, now = Date.now()): string {
  const message = String(first(error) ?? "");
  if (!message.trim()) return "";
  if (!secret()) return process.env.NODE_ENV === "production" ? "" : message.trim();
  const m = /^(\d{9,11})\.([0-9a-f]{32})$/.exec(String(first(sig) ?? ""));
  if (!m) return "";
  const ts = Number(m[1]);
  const age = now / 1000 - ts;
  if (age > ERROR_MAX_AGE_SECONDS || age < -60) return "";
  const want = Buffer.from(mac(message, ts));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got) ? message.trim() : "";
}
