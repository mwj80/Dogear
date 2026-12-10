"use client";

import { useEffect, useState } from "react";
import Reader from "../[childId]/book/[slug]/reader";

type OfflineBook = {
  bookId: string;
  slug: string;
  title: string;
  author: string;
  epubPath: string;
  startLocation: number;
  startCfi: string | null;
  initialTotal: number;
  readThis: number;
  readAcross: number;
  today: string;
};

type Shelf = { kid: string | null; books: OfflineBook[]; online?: boolean; offlineCredit?: boolean };

const KID_PATH = /^\/kid\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/book\/([A-Za-z0-9._-]+))?\/?$/i;

/**
 * P263: Kid Home and the reader with no connection. Shown by the service worker in place of /kid/<id> and
 * /kid/<id>/book/<slug> when the network cannot be reached. Lists only the books this kid opened on this device
 * while signed in (the worker answers /__lit-offline/shelf for the page's own kid, and only before that kid's
 * sign-in ends). Nothing about rewards, money or the shop is shown here.
 */
export default function OfflineKid() {
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [path, setPath] = useState<{ kid: string; slug: string | null } | null>(null);
  const [online, setOnline] = useState(false);

  useEffect(() => {
    const m = KID_PATH.exec(window.location.pathname);
    setPath(m ? { kid: m[1].toLowerCase(), slug: m[2] ?? null } : null);
    fetch("/__lit-offline/shelf", { cache: "no-store" })
      .then((r) => (r.ok && (r.headers.get("content-type") || "").includes("json") ? r.json() : null))
      .then((j: Shelf | null) => setShelf(j && j.kid ? j : { kid: null, books: [] }))
      .catch(() => setShelf({ kid: null, books: [] }));
    const update = () => setOnline(navigator.onLine);
    update();
    // P264 (retest note): when the connection comes back while the offline shelf is open, go on to the real Kid Home
    // without waiting for a tap (the worker sends the queued save as that page loads). Only on a real offline -> online
    // change, once, and never from inside a book, so a kid mid-page isn't moved; there the next tap loads online.
    let moved = false;
    const backOnline = () => {
      update();
      const now = KID_PATH.exec(window.location.pathname);
      if (moved || !now || now[2]) return;
      moved = true;
      window.setTimeout(() => {
        if (navigator.onLine) window.location.replace(`/kid/${now[1].toLowerCase()}`);
      }, 1500);
    };
    window.addEventListener("online", backOnline);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", backOnline);
      window.removeEventListener("offline", update);
    };
  }, []);

  if (!shelf) return <main className="narrow"><p className="muted">Opening your books…</p></main>;

  const backOnline = online && (
    <p>
      <a href={path ? `/kid/${path.kid}` : "/"} data-testid="back-online">You’re back online. Open the full LitLoot</a>
    </p>
  );

  if (!path || !shelf.kid || shelf.kid !== path.kid) {
    return (
      <main className="narrow">
        <h1>You’re offline</h1>
        <p>LitLoot needs an internet connection to sign in. Books you opened on this device while signed in can be read offline.</p>
        {backOnline}
      </main>
    );
  }

  const home = `/kid/${path.kid}`;
  const note = (
    <p className="muted" data-testid="offline-note">
      {/* P264: the wording follows the family's offline credit switch (as the server last told this device). */}
      {shelf.offlineCredit
        ? "Reading offline saves your place and counts toward rewards, up to the daily limit, once you’re back online. The shop needs a connection."
        : "Reading offline saves your place. Only reading online earns rewards, and the shop needs a connection."}
    </p>
  );

  if (path.slug) {
    const book = shelf.books.find((b) => b.slug === path.slug);
    if (!book) {
      return (
        <main className="narrow">
          <header className="top"><a href={home}>Kid Home</a></header>
          <h1>Not on this device</h1>
          <p>This book hasn’t been saved for offline reading on this device. Open it once while you’re online.</p>
          {backOnline}
        </main>
      );
    }
    return (
      <main className="narrow">
        <header className="top"><a href={home}>Kid Home</a></header>
        <h1>{book.title}</h1>
        <p>{book.author}</p>
        {backOnline}
        {note}
        <Reader
          childId={path.kid}
          bookId={book.bookId}
          epubPath={book.epubPath}
          startLocation={book.startLocation}
          startCfi={book.startCfi}
          initialTotal={book.initialTotal}
          readThis={book.readThis}
          readAcross={book.readAcross}
          todayPages={0}
          title={book.title}
          author={book.author}
          coverUrl={null}
          teaser={null}
          rewards={[]}
          assignments={[]}
          today={book.today}
        />
      </main>
    );
  }

  return (
    <main className="narrow">
      <h1>Your books on this device</h1>
      {backOnline}
      {note}
      {shelf.books.length === 0 ? (
        <p data-testid="shelf-empty">No books are saved on this device yet. Open a book once while you’re online.</p>
      ) : (
        <ul data-testid="shelf">
          {shelf.books.map((b) => (
            <li key={b.bookId}>
              <a href={`${home}/book/${b.slug}`}>{b.title}</a> <span className="muted">{b.author}</span>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
