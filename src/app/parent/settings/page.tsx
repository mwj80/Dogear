import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { sql } from "@/lib/db";
import { ParentHeader } from "../header";
import { ChangeName } from "../change-name";
import { rotateFamilyCode, setOfflineCredit } from "../actions";
import { ConfirmButton } from "../../teacher/confirm-button";
import { SubmitButton } from "@/app/submit-button";
import { shownError } from "@/lib/form-error";

export const metadata = { title: "Settings" };

export default async function SettingsPage({
  searchParams
}: {
  searchParams: Promise<{ error?: string; es?: string; famcode?: string; offline?: string; name?: string }>;
}) {
  const sp = await searchParams;
  const formError = shownError(sp.error, sp.es);
  const { userId } = await auth();
  if (!userId) redirect("/sign-in");

  const { email, verified } = await clerkIdentity();
  const household = await ensureHousehold({ clerkUserId: userId, email, verified });
  const db = sql();

  const nameRow = await db`
    SELECT display_name FROM users WHERE clerk_user_id = ${userId} LIMIT 1
  `;
  const parentName = (nameRow[0] as { display_name?: string | null } | undefined)?.display_name ?? "";

  const codeRow = await db`
    SELECT family_code FROM households WHERE id = ${household.household_id}::uuid LIMIT 1
  `;
  const familyCode = (codeRow[0] as { family_code?: string } | undefined)?.family_code ?? "";

  // P264: offline reading credit (on unless turned off). Null when the setting can't be read yet.
  let offlineCreditOn: boolean | null = null;
  try {
    const row = await db`
      SELECT offline_credit_off FROM households WHERE id = ${household.household_id}::uuid LIMIT 1
    `;
    offlineCreditOn = !(row[0] as { offline_credit_off?: boolean } | undefined)?.offline_credit_off;
  } catch {
    offlineCreditOn = null;
  }

  return (
    <main className="narrow">
      <ParentHeader back />
      <h1>Settings</h1>

      <div className="card">
        <h2>Account</h2>
        <p style={{ overflowWrap: "anywhere" }}>Email: {email}</p>
        <ChangeName current={parentName} />
        {/* P452 (Matt, Dec 14): confirm a saved parent name. */}
        {sp.name === "saved" && (
          <p className="unlocked" role="status" style={{ margin: "0.35rem 0 0" }}>Name saved.</p>
        )}
        {/* P459 (Matt, Dec 14): a blank name was not saved. */}
        {sp.name === "blank" && (
          <p className="warning" role="alert" style={{ margin: "0.35rem 0 0" }}>Enter a name.</p>
        )}
      </div>

      {familyCode && (
        <div className="card">
          <h2>Family code</h2>
          <p>
            Family code: <strong>{familyCode}</strong>
            <span className="muted"> — only needed for kids who don&apos;t have a username yet.</span>
          </p>
          {formError && <div className="warning" role="alert">{formError}</div>}
          {!formError && sp.famcode === "new" && (
            <p className="unlocked" role="status">New family code is ready. The old code no longer works.</p>
          )}
          {/* P258: replace a family code that was shared too widely. */}
          <form action={rotateFamilyCode}>
            <p className="muted">
              If this code was shared with the wrong people, make a new one. The old code stops working right away.
              Kids who sign in with a username aren&apos;t affected. Kids who sign in with the family code and their
              name will need the new code.
            </p>
            <ConfirmButton
              message="Make a new family code? The old code stops working right away. Kids who sign in with the family code and their name will need the new code."
              className="btn secondary"
            >
              New family code
            </ConfirmButton>
          </form>
        </div>
      )}

      {offlineCreditOn !== null && (
        <div className="card" id="offline-reading">
          <h2>Offline reading</h2>
          <p>
            Offline reading credit is <strong>{offlineCreditOn ? "on" : "off"}</strong> for all your kids.
          </p>
          <p className="muted">
            {offlineCreditOn
              ? "When it’s on, reading a downloaded book with no internet counts toward rewards once the device is back online, up to about 30 minutes (90 pages) per kid each day. The server times it, so changing the device clock or tapping through pages fast doesn’t add more."
              : "When it’s off, kids can still read downloaded books with no internet and their place is saved, but only reading online counts toward rewards."}
          </p>
          {sp.offline === "unavailable" && <div className="warning" role="alert">This setting can&apos;t be changed right now. Try again later.</div>}
          {(sp.offline === "on" || sp.offline === "off") && (
            <p className="unlocked" role="status">{sp.offline === "on" ? "Offline reading credit is now on for all your kids." : "Offline reading credit is now off for all your kids."}</p>
          )}
          <form action={setOfflineCredit}>
            <input type="hidden" name="offline_credit" value={offlineCreditOn ? "off" : "on"} />
            <SubmitButton className="btn secondary">
              {offlineCreditOn ? "Turn off offline credit" : "Turn on offline credit"}
            </SubmitButton>
          </form>
        </div>
      )}

      <p>
        <Link href="/parent/delete">Delete account</Link>
      </p>
    </main>
  );
}
