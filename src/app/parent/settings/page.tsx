import Link from "next/link";
import { auth } from "@clerk/nextjs/server";
import { redirect } from "next/navigation";
import { ensureHousehold } from "@/lib/ensure-household";
import { clerkIdentity } from "@/lib/clerk-identity";
import { sql } from "@/lib/db";
import { ParentHeader } from "../header";
import { ChangeName } from "../change-name";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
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

  return (
    <main className="narrow">
      <ParentHeader back />
      <h1>Settings</h1>

      <div className="card">
        <h2>Account</h2>
        <p style={{ overflowWrap: "anywhere" }}>Email: {email}</p>
        <ChangeName current={parentName} />
      </div>

      {familyCode && (
        <div className="card">
          <h2>Family code</h2>
          <p>
            Family code: <strong>{familyCode}</strong>
            <span className="muted"> — kids use this with their name and PIN to sign in.</span>
          </p>
        </div>
      )}

      <p>
        <Link href="/parent/delete">Delete account</Link>
      </p>
    </main>
  );
}
