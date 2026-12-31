import { SubmitButton } from "@/app/submit-button";
import { resetPinWithCode } from "./actions";
import { BackLink } from "@/app/back-link";

export const metadata = { title: "Forgot PIN" };

export default async function ForgotPinPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const params = await searchParams;
  const error =
    params.error === "missing"
      ? "Enter your username, the reset code and a new PIN."
      : params.error === "pin"
        ? "The new PIN must be 4 digits, typed the same twice."
        : params.error === "easy"
          ? "Please pick a less obvious PIN (not 0000, 1234 or other easy ones)."
        : params.error === "bad"
          ? "That username and reset code did not match, or the code was already used or expired. Ask a grown-up to contact LitLoot support for a new one."
          : params.error === "locked"
            ? "Too many tries. Wait an hour and try again."
            : null;

  return (
    <main className="narrow">
      <header className="top">
        <BackLink href="/kid/sign-in" place="kid sign in" />
      </header>
      <h1>Forgot your PIN?</h1>
      <p>
        Ask your parent to set a new one on their Kids page. If you don&apos;t have a linked parent and have a
        reset code, enter it here with your username and pick a new PIN.
      </p>
      {error && (
        <div className="card" style={{ borderColor: "#d32f2f" }}>
          <p className="overdue" role="alert">{error}</p>
        </div>
      )}
      <div className="card">
        <form action={resetPinWithCode} className="stack">
          <label>
            Username
            <input name="username" required maxLength={40} autoComplete="username" autoCapitalize="none" />
          </label>
          <label>
            Reset code
            <input name="code" required maxLength={14} autoComplete="off" style={{ textTransform: "uppercase" }} />
          </label>
          <label>
            New PIN
            <input name="pin" type="password" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="new-password" placeholder="4 digits" />
          </label>
          <label>
            New PIN again
            <input name="pin2" type="password" required inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="new-password" placeholder="4 digits" />
          </label>
          <SubmitButton className="btn btn-lg btn-block" pendingLabel="Saving…">
            Set new PIN
          </SubmitButton>
        </form>
      </div>
    </main>
  );
}
