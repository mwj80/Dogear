import Link from "next/link";
import { createKidAccount } from "./actions";
import { SubmitButton } from "@/app/submit-button";

export const metadata = { title: "Create kid account" };

export default async function CreateKidPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const error =
    params.error === "missing"
      ? "Enter a username, name, age, and a 4-digit PIN."
      : params.error === "noname"
          ? "Enter a name."
      : params.error === "young"
          ? "You must be 13 or older to create an account without a parent. Ask a parent to set one up for you."
          : params.error === "limit"
            ? "Too many accounts were made from this connection today. Try again tomorrow, or ask a parent to set one up for you."
            : params.error === "mismatch"
              ? "The two PINs don't match."
            : params.error === "pin"
              ? "PIN must be 4 digits."
              : params.error === "easy"
                ? "Please pick a less obvious PIN (not 0000, 1234 or other easy ones)."
            : params.error === "utaken"
              ? "That username is taken. Try another one."
              : params.error === "uformat"
                ? "Usernames are 3 to 20 letters, numbers, or underscores (no spaces)."
                : params.error === "ublocked"
                  ? "Please pick a different username."
                  : params.error === "urealname"
                    ? "Don't use your real name as your username. Make up a nickname instead."
                    : params.error === "nameblocked"
                      ? "That name can't be used. Please use your first name or a nickname."
                      : null;

  return (
    <main className="narrow">
      <header className="top">
        <Link href="/">✨ LitLoot</Link>
      </header>
      <h1>Create a kid account</h1>
      <p>For teens using LitLoot for class assignments. No parent account required. No rewards until a parent claims you.</p>
      {error && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p role="alert">{error}</p>
        </div>
      )}
      <div className="card">
        <form action={createKidAccount} className="stack">
          <label>
            Username (you sign in with this)
            <input
              name="username"
              required
              minLength={3}
              maxLength={20}
              pattern="[A-Za-z0-9_]{3,20}"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="3-20 letters, numbers or _"
            />
            <span className="muted">Make up a nickname, not your real name (like bookfox_27).</span>
          </label>
          <label>
            Your name
            <input name="name" required maxLength={40} />
          </label>
          <label>
            Your age
            <input name="age" type="number" min={1} max={18} step={1} required />
          </label>
          <label>
            PIN (4 digits)
            <input name="pin" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" placeholder="4 digits" />
          </label>
          <label>
            PIN again
            <input name="pin2" type="password" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required autoComplete="new-password" placeholder="4 digits" />
          </label>
          <SubmitButton pendingLabel="Creating…">Create account</SubmitButton>
        </form>
      </div>
      <p>
        <Link href="/kid/sign-in">Already have an account? Sign in</Link>
      </p>
    </main>
  );
}
