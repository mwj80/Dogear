import Link from "next/link";
import { ClearOfflineBooks } from "../clear-offline-books";

export const metadata = { title: "Signed out", robots: { index: false } };

/**
 * P261: every sign-out (kid, parent, teacher) comes through here. The page removes the books stored in this
 * browser (see clear-offline-books.tsx) and then goes on to the matching sign-in page. Only two fixed
 * destinations exist, so the address can't send anyone elsewhere.
 */
export default async function SignedOutPage({ searchParams }: { searchParams: Promise<{ to?: string }> }) {
  const { to } = await searchParams;
  const next = to === "kid" ? "/kid/sign-in" : "/sign-in";
  return (
    <main className="center">
      <div className="card" style={{ maxWidth: 420, textAlign: "center" }}>
        <h1>Signed out</h1>
        <p>Clearing books saved on this device…</p>
        <Link href={next}>Continue</Link>
        <ClearOfflineBooks next={next} />
      </div>
    </main>
  );
}
