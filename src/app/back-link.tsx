import Link from "next/link";

/** P595: the one back link. Put it top-left in the page header, above the heading. Wording is always back to a place.
 *  P596: the arrow is hidden from assistive tech, so the accessible name is "Back to <place>".
 *  One wrapper keeps the space between the arrow and the words, because the link itself is inline-flex. */
export function BackLink({ href, place }: { href: string; place: string }) {
  return (
    <Link href={href} className="back-link">
      <span><span aria-hidden="true">←</span> Back to {place}</span>
    </Link>
  );
}
