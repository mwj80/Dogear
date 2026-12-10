import type { Metadata } from "next";
import OfflineKid from "./offline-kid";

// P263: the offline shell. A static page with no personal data (built once, the same for everyone). The service
// worker keeps a copy per signed-in kid and shows it, with no connection, for Kid Home and the reader. The kid's book
// list comes from the worker at run time (see public/sw.js), never from this page.
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Offline reading",
  robots: { index: false, follow: false }
};

export default function OfflinePage() {
  return <OfflineKid />;
}
