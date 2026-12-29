import Link from "next/link";
import { SubmitButton } from "@/app/submit-button";
import { redirect } from "next/navigation";
import { signInKid, signInDeviceKid } from "./actions";
import { readKidSession } from "@/lib/kid-auth";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";
import { readFamilyDevice } from "@/lib/family-device";
import { Avatar } from "@/app/avatar";
import { ensureSchema } from "@/lib/ensure-schema";
import { PurgeStoredBooks } from "@/app/clear-offline-books";
import { carriedBookPath, carriedNextQuery } from "@/lib/kid-path";

export const metadata = { title: "Kid sign in" };

export default async function KidSignInPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; next?: string; kid?: string; manual?: string; fc?: string }>;
}) {
  const session = await readKidSession();
  if (session) {
    if (isUuid(session)) {
      const rows = await sql()`SELECT 1 FROM children WHERE id = ${session}::uuid LIMIT 1`;
      if (rows[0]) redirect(`/kid/${session}`);
    }
    redirect("/kid/sign-in/clear");
  }
  const params = await searchParams;
  // P316: the book page a signed-out kid asked for, carried through the picker and the forms (only a plain /kid/<id>/book/<slug>).
  const nextBook = carriedBookPath(params.next);
  const nextQ = carriedNextQuery(params.next);

  // P138: on a device a parent chose to remember, kids tap their picture and enter their PIN.
  const device = params.manual ? null : await readFamilyDevice();
  if (device) {
    await ensureSchema();
    const kids = (await sql()`
      SELECT id::text AS id, display_name, avatar
      FROM children
      WHERE household_id = ${device.householdId}::uuid AND pin_hash IS NOT NULL
      ORDER BY created_at
    `) as { id: string; display_name: string; avatar: string | null }[];
    const picked = kids.find((k) => k.id === params.kid);
    const deviceError =
      params.error === "no"
        ? "That PIN did not match. Try again."
        : params.error === "locked"
          ? "Too many tries. This account is locked for an hour."
          : params.error === "locked24"
            ? "Too many tries today. This account is locked for 24 hours. Ask a grown-up for help."
          : params.error === "missing"
            ? "Enter your PIN."
            : null;
    if (kids.length > 0) {
      return (
        <main className="narrow">
          {/* P262: this page is only shown with no kid signed in, so no kid's stored books belong on this browser. */}
          <PurgeStoredBooks scope="kid" />
          <header className="top">
            <Link href="/">✨ LitLoot</Link>
          </header>
          {picked ? (
            <>
              <h1>Hi, {picked.display_name}!</h1>
              {deviceError && (
                <div className="card" style={{ borderColor: "#d32f2f" }}>
                  <p className="overdue" role="alert">{deviceError}</p>
                </div>
              )}
              <div className="card" style={{ textAlign: "center" }}>
                <Avatar id={picked.id} name={picked.display_name} avatar={picked.avatar} size={96} />
                <form action={signInDeviceKid} className="stack" style={{ marginTop: "0.75rem" }}>
                  <input type="hidden" name="kid_id" value={picked.id} />
                  <input type="hidden" name="next" value={nextBook} />
                  <label>
                    Your PIN
                    <input
                      name="pin"
                      type="password"
                      required
                      autoFocus
                      inputMode="numeric"
                      pattern="[0-9]{4}"
                      maxLength={4}
                      autoComplete="off"
                      placeholder="4 digits"
                      style={{ fontSize: "1.5rem", letterSpacing: "0.3em", textAlign: "center" }}
                    />
                  </label>
                  <SubmitButton className="btn btn-lg btn-block" pendingLabel="Signing in…">
                    Sign in
                  </SubmitButton>
                </form>
              </div>
              <p>
                <Link href={nextBook ? `/kid/sign-in?next=${encodeURIComponent(nextBook)}` : "/kid/sign-in"}>Not you? Pick again</Link>
              </p>
            </>
          ) : (
            <>
              <h1>Who&apos;s reading?</h1>
              <p>Tap your picture.</p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "1rem", justifyContent: "center", margin: "1rem 0" }}>
                {kids.map((k) => (
                  <Link
                    key={k.id}
                    href={`/kid/sign-in?kid=${k.id}${nextQ}`}
                    style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "0.35rem", minWidth: "96px", textDecoration: "none", color: "inherit" }}
                  >
                    <Avatar id={k.id} name={k.display_name} avatar={k.avatar} size={80} />
                    <span style={{ fontWeight: 600 }}>{k.display_name}</span>
                  </Link>
                ))}
              </div>
            </>
          )}
          <p className="muted">
            <Link className="tap-link" href={`/kid/sign-in?manual=1${nextQ}`}>Sign in with a username instead</Link>
          </p>
        </main>
      );
    }
  }

  const error =
    params.error === "missing"
      ? "Enter your username and PIN."
      : params.error === "no"
        ? "That username and PIN did not match. Check them and try again. (If your parent picked a username for you, the family code no longer works: use the username.)"
        : params.error === "locked"
          ? "Too many tries. This account is locked for an hour."
          : params.error === "locked24"
            ? "Too many tries today. This account is locked for 24 hours. Ask a grown-up for help."
          // P429: a picture-and-PIN sign-in whose remembered-device cookie was gone landed here with no word.
          : params.error === "device"
            ? "This device isn't remembered anymore. Sign in with your username and PIN."
          : null;

  return (
    <main className="narrow">
          {/* P262: this page is only shown with no kid signed in, so no kid's stored books belong on this browser. */}
          <PurgeStoredBooks scope="kid" />
      <header className="top">
        <Link href="/">✨ LitLoot</Link>
      </header>
      <h1>Kid sign in</h1>
      <p>Sign in with your username and PIN.</p>
      {error && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">{error}</p>
        </div>
      )}
      <div className="card">
        <form action={signInKid} className="stack">
          <input type="hidden" name="next" value={params.next ?? ""} />
          <label>
            Username
            <input name="name" required maxLength={40} autoComplete="username" autoCapitalize="none" />
          </label>
          {/* P525: reopen the family-code section after an error from a family-code sign-in (?fc=1). */}
          <details open={params.fc === "1" ? true : undefined}>
            <summary style={{ cursor: "pointer" }}>No username yet? Use your family code</summary>
            <p className="muted" style={{ margin: "0.35rem 0" }}>
              Enter the family code from your parent, and type your first name in the box above.
            </p>
            <label>
              Family code
              <input name="family_code" maxLength={6} autoComplete="off" placeholder="From a parent" style={{ textTransform: "uppercase" }} />
            </label>
          </details>
          <label>
            PIN
            <input
              name="pin"
              type="password"
              required
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              autoComplete="current-password"
              placeholder="4 digits"
              style={{ fontSize: "1.5rem", letterSpacing: "0.3em", textAlign: "center" }}
            />
          </label>
          <p className="muted">Forgot your PIN? Ask your parent to set a new one on their Kids page. No parent linked? <Link className="tap-link" href="/kid/forgot-pin">Use a reset code</Link>. Forgot your username? Ask a grown-up to contact LitLoot support.</p>
          <SubmitButton className="btn btn-lg btn-block" pendingLabel="Signing in…">
            Sign in
          </SubmitButton>
        </form>
      </div>
          <p><Link className="tap-link" href="/kid/create">Create a kid account</Link> (no parent needed)</p>
    </main>
  );
}
