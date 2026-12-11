import Link from "next/link";
import { APP_STORE_NOTE } from "@/lib/app-shell";

export const metadata = { title: "LitLoot", robots: { index: false } };

/** M6 Batch 2: where the iPhone app lands instead of a funding or book-buying page. Neutral text only. */
export default function AppNotePage() {
  return (
    <main className="narrow">
      <div className="card">
        <p>{APP_STORE_NOTE}</p>
      </div>
      <p><Link href="/">Back to LitLoot</Link></p>
    </main>
  );
}
