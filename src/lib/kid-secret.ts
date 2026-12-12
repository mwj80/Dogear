/**
 * P350: the server secret behind LitLoot's one-time link codes, PIN-reset codes and remembered-device tokens
 * (KID_AUTH_SECRET, the same variable the kid PIN hashes and kid sessions use in kid-auth.ts).
 *
 * These used to fall back to an empty string when the variable was missing: the codes were still
 * hashed, but with an empty, public key, so anyone who could read the database could work out a valid code.
 * Now, on the live site (Vercel Production, or any build that is not on Vercel and runs in production mode) a missing
 * or demo value throws, so the action stops instead of weakening itself. Vercel Preview deployments and local
 * development keep working without the variable by using a fixed demo key; nothing real is protected there.
 * When the variable is set, the key text is exactly what it was before, so existing codes and device tokens stay valid.
 */
const DEMO_SECRET = "litloot-kid-pin-demo";

export function kidSecret(): string {
  const value = process.env.KID_AUTH_SECRET;
  if (value && value !== DEMO_SECRET) return value;
  const vercelEnv = process.env.VERCEL_ENV;
  const live = vercelEnv ? vercelEnv === "production" : process.env.NODE_ENV === "production";
  if (live) throw new Error("KID_AUTH_SECRET must be set to a unique value in production");
  return DEMO_SECRET;
}
