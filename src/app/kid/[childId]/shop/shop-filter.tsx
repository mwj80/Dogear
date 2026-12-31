"use client";

import { useEffect, useRef, useState } from "react";

/**
 * P594: display only. Filters the shop books already on the page by title or author as the kid types in the
 * shop's existing search box (input[name=q]), with no server request. Pressing Search still runs the
 * existing server search. Each book card carries data-shop-text; each genre section data-shop-section.
 * Purchase forms inside the cards are untouched.
 */
export function ShopFilter({ children }: { children: React.ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [noMatch, setNoMatch] = useState(false);

  useEffect(() => {
    const input = document.querySelector<HTMLInputElement>('form[method="get"] input[name="q"]');
    if (!input) return;
    const onInput = () => setQuery(input.value);
    input.addEventListener("input", onInput);
    return () => input.removeEventListener("input", onInput);
  }, []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    let total = 0;
    root.querySelectorAll<HTMLElement>("[data-shop-section]").forEach((section) => {
      let visible = 0;
      section.querySelectorAll<HTMLElement>("[data-shop-book]").forEach((book) => {
        total++;
        const text = (book.getAttribute("data-shop-text") || "").toLowerCase();
        const match = words.every((w) => text.includes(w));
        book.hidden = !match;
        if (match) {
          visible++;
          shown++;
        }
      });
      section.hidden = visible === 0;
      // While searching, open "Show all" so matches further down a section are not hidden.
      // While searching, the "Show all" toggle is not needed (matches are already open), so hide it.
      section.querySelectorAll<HTMLElement>("details.shop-more > summary").forEach((sum) => {
        sum.hidden = words.length > 0;
      });
      section.querySelectorAll<HTMLDetailsElement>("details.shop-more").forEach((d) => {
        if (words.length > 0) {
          if (!d.open) {
            d.dataset.shopOpened = "1";
            d.open = true;
          }
        } else if (d.dataset.shopOpened) {
          d.open = false;
          delete d.dataset.shopOpened;
        }
      });
    });
    setNoMatch(words.length > 0 && total > 0 && shown === 0);
  }, [query]);

  return (
    <div ref={rootRef} data-shop-filter="">
      {children}
      {noMatch && (
        <div className="card" role="status" data-shop-nomatch="">
          <p>No books match “{query.trim()}”.</p>
          <p className="muted">Try a different title or author.</p>
        </div>
      )}
    </div>
  );
}
