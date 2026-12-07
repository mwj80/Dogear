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
        ? "That name and PIN did not match. Check them and try again."
        : params.error === "code"
          ? "Enter your family code. If you made your own account, enter the claim code you were shown instead."
          : params.error === "locked"
            ? "Too many tries. This account is locked for an hour."
            : null;

  return (
    <main className="narrow">
      <header className="top">
        <Link href="/">✨ LitLoot</Link>
      </header>
      <h1>Kid sign in</h1>
      <p>Use your family code, name, and PIN.</p>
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
            Your name
            <input name="name" required maxLength={40} autoComplete="username" />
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
          <details>
            <summary>I'm a teen without a family code</summary>
            <label>
              Claim code
              <input name="claim_code" maxLength={6} autoComplete="off" placeholder="Optional" style={{ textTransform: "uppercase" }} />
            </label>
            <p className="muted">Teens without a family enter the claim code from account setup and leave the family code blank.</p>
            <p className="muted">Lost your claim code? Ask a grown-up to contact LitLoot support.</p>
          </details>
          <button type="submit" className="btn btn-lg btn-block">
            Sign in
          </button>
        </form>
      </div>
          <p><Link href="/kid/create">Create a kid account</Link> (no parent needed)</p>
    </main>
  );
}
