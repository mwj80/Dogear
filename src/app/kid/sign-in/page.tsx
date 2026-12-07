import Link from "next/link";
import { redirect } from "next/navigation";
import { signInKid } from "./actions";
import { readKidSession } from "@/lib/kid-auth";
import { sql } from "@/lib/db";
import { isUuid } from "@/lib/ids";

export const metadata = { title: "Kid sign in" };

export default async function KidSignInPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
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
  const error =
    params.error === "missing"
      ? "Enter your name and PIN."
      : params.error === "no"
        ? "That name or username and PIN did not match. Check them and try again."
        : params.error === "locked"
          ? "Too many tries. This account is locked for an hour."
          : null;

  return (
    <main className="narrow">
      <header className="top">
        <Link href="/">✨ LitLoot</Link>
      </header>
      <h1>Kid sign in</h1>
      <p>Kids in a family: family code, name, and PIN. Teens with a username: leave the family code blank and enter your username and PIN.</p>
      {error && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue">{error}</p>
        </div>
      )}
      <div className="card">
        <form action={signInKid} className="stack">
          <input type="hidden" name="next" value={params.next ?? ""} />
          <label>
            Family code
            <input name="family_code" maxLength={6} autoComplete="off" placeholder="From a parent" style={{ textTransform: "uppercase" }} />
          </label>
          <label>
            Your name or username
            <input name="name" required maxLength={40} autoComplete="username" autoCapitalize="none" />
          </label>
          <label>
            PIN
            <input
              name="pin"
              required
              inputMode="numeric"
              pattern="[0-9]{4}"
              maxLength={4}
              autoComplete="current-password"
              placeholder="4 digits"
              style={{ fontSize: "1.5rem", letterSpacing: "0.3em", textAlign: "center" }}
            />
          </label>
          <p className="muted">Forgot your PIN? <Link href="/kid/forgot-pin">Use a reset code</Link> (a grown-up can get one from LitLoot support). Forgot your username? Ask a grown-up to contact LitLoot support.</p>
          <button type="submit" className="btn btn-lg btn-block">
            Sign in
          </button>
        </form>
      </div>
          <p><Link href="/kid/create">Create a kid account</Link> (no parent needed)</p>
    </main>
  );
}
