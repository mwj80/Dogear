/**
 * P346: safe defaults for the settings that live payments depend on.
 *
 * Rule: in a LIVE environment (a live Stripe key, or a Tremendous key that is not a sandbox "TEST_" key) a missing
 * required value fails loudly (a clear server log line, a safe message for the user, no money moving) instead of
 * quietly using a test or placeholder value. Sandbox / test behavior is unchanged.
 * Nothing here ever logs a key or any other secret: only the NAME of the missing setting.
 */

/** The sandbox funding source this app used as a built-in default. It is only ever used with a sandbox ("TEST_")
 *  Tremendous key; a live key must bring its own TREMENDOUS_FUNDING_SOURCE. */
export const SANDBOX_FUNDING_SOURCE_DEFAULT = "422B4WJW7GT7";

export const DEFAULT_EMAIL_FROM = "LitLoot <admin@litloot.net>";
export const DEFAULT_ADMIN_EMAIL = "admin@litloot.net";

/** True for a live Stripe key (sk_live_ / rk_live_). */
export function stripeIsLive(): boolean {
  return /^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY ?? "");
}

/** True when a Tremendous key is set and is not a sandbox ("TEST_") key. */
export function tremendousIsLive(): boolean {
  const key = process.env.TREMENDOUS_API_KEY ?? "";
  return key.length > 0 && !key.startsWith("TEST_");
}

const warned = new Set<string>();
function warnOnce(id: string, message: string) {
  if (warned.has(id)) return;
  warned.add(id);
  console.warn(message);
}

/** Funding source for a Tremendous order. Sandbox key: TREMENDOUS_FUNDING_SOURCE, else the old sandbox default
 *  (unchanged behavior). Live key: TREMENDOUS_FUNDING_SOURCE is required, and the sandbox default is refused. */
export function tremendousFundingSource(apiKey: string): { ok: true; id: string } | { ok: false; reason: string } {
  const set = (process.env.TREMENDOUS_FUNDING_SOURCE ?? "").trim();
  if (apiKey.startsWith("TEST_")) return { ok: true, id: set || SANDBOX_FUNDING_SOURCE_DEFAULT };
  if (!set) return { ok: false, reason: "TREMENDOUS_FUNDING_SOURCE is not set" };
  if (set === SANDBOX_FUNDING_SOURCE_DEFAULT) return { ok: false, reason: "TREMENDOUS_FUNDING_SOURCE is the built-in sandbox funding source" };
  return { ok: true, id: set };
}

/** The From address for every email. EMAIL_FROM, else the LitLoot address (never the Resend test sender). */
export function emailFrom(): string {
  const v = (process.env.EMAIL_FROM ?? "").trim();
  if (v) return v;
  warnOnce("email_from", "[config] EMAIL_FROM is not set; sending from " + DEFAULT_EMAIL_FROM);
  return DEFAULT_EMAIL_FROM;
}

/** Who gets admin ALERT emails. ADMIN_EMAILS, else admin@litloot.net with a warning (alerts must not go nowhere).
 *  This is not the admin sign-in list: admin access (src/lib/admin.ts) still fails closed when ADMIN_EMAILS is empty. */
export function adminAlertEmails(): string[] {
  const list = (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  if (list.length) return list;
  warnOnce("admin_emails", "[config] ADMIN_EMAILS is empty; admin alert emails go to " + DEFAULT_ADMIN_EMAIL);
  return [DEFAULT_ADMIN_EMAIL];
}

/** Can a parent add funds? Needs a Stripe key; with a LIVE key it also needs the webhook secret, so refunds and
 *  disputes on real money are never missed. Logs the name of the missing setting (once per process). */
export function paymentsReady(): boolean {
  if (!process.env.STRIPE_SECRET_KEY) {
    warnOnce("stripe_key", "[config] STRIPE_SECRET_KEY is not set; Add Funds is unavailable");
    return false;
  }
  if (stripeIsLive() && !process.env.STRIPE_WEBHOOK_SECRET) {
    warnOnce("stripe_whsec", "[config] LIVE Stripe key but STRIPE_WEBHOOK_SECRET is not set; Add Funds is unavailable until it is set");
    return false;
  }
  return true;
}
