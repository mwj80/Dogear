/**
 * P181: where Stripe Checkout sends the parent back to. Only these exact hosts are trusted from the
 * request headers; anything else (another *.vercel.app, "localhost.evil.test", a host with a port on
 * production) falls back to the configured app URL.
 */
const PRODUCTION_HOSTS = new Set(["app.litloot.us", "dogear-iota.vercel.app"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function checkoutReturnOrigin(hostHeader: string | null, protoHeader: string | null, fallback: string) {
  const host = (hostHeader || "").split(",")[0].trim().toLowerCase();
  const proto = (protoHeader || "https").split(",")[0].trim().toLowerCase();
  const m = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/.exec(host);
  if (m) {
    const [, name, port] = m;
    if (PRODUCTION_HOSTS.has(name) && !port && proto === "https") return `https://${name}`;
    if (LOCAL_HOSTS.has(name) && (proto === "http" || proto === "https")) return `${proto}://${host}`;
  }
  return fallback;
}
