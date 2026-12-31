import Link from "next/link";

/** P595: the one back link. Put it top-left in the page header, above the heading. Wording is always back to a place. */
export function BackLink({ href, place }: { href: string; place: string }) {
  return (
    <Link href={href} className="back-link">
      ← Back to {place}
    </Link>
  );
}
