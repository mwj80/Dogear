import Link from "next/link";

export const metadata = { title: "Support" };

export default function SupportPage() {
  return (
    <main>
      <header className="top">
        <Link href="/">Home</Link>
      </header>
      <h1>Support</h1>
      <div className="card">
        <p>Questions or a problem with an account? Email <a href="mailto:admin@litloot.net">admin@litloot.net</a>.</p>
      </div>
      <div className="card">
        <h2>How is reading counted?</h2>
        <p>Pages count while a book is open and the reader is on the screen. Flipping ahead faster than the reading time does not add pages. The highest page reached is what a "reach page N" reward uses.</p>
        <h2>How do rewards unlock?</h2>
        <p>A reward unlocks when the kid meets its goal. The cost comes from the family balance. If the balance is short, the reward waits until funds are added.</p>
        <h2>Who sees a gift card link?</h2>
        <p>Parents always see the link on the parent dashboard. A kid sees it only when the parent turns on "see gift card links" for that kid.</p>
      </div>
    </main>
  );
}
