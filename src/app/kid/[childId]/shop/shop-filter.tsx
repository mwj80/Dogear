"use client";

import { useEffect, useRef, useState } from "react";
import { normalizeShopSearch } from "@/lib/shop-search";

/**
 * P594: display only. Filters the shop books already on the page by title or author as the kid types in the
 * shop's existing search box (input[name=q]), with no server request. Pressing Search still runs the
 * existing server search. Each book card carries data-shop-text; each genre section data-shop-section.
 * Purchase forms inside the cards are untouched.
 * P596: matching ignores accents, apostrophe/quote style and case, and the search text includes the series name.
 */
function matches(query: string, text: string): boolean {
  const raw = query.trim();
  if (!raw) return true;
  const q = normalizeShopSearch(raw);
  const hay = normalizeShopSearch(text);
  if (!q) return text.toLowerCase().includes(raw.toLowerCase());
  if (hay.includes(q)) return true;
  const words = q.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((w) => hay.includes(w));
}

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
    const searching = query.trim().length > 0;
    let shown = 0;
    let total = 0;
    root.querySelectorAll<HTMLElement>("[data-shop-section]").forEach((section) => {
      let visible = 0;
      section.querySelectorAll<HTMLElement>("[data-shop-book]").forEach((book) => {
        total++;
        const text = book.getAttribute("data-shop-text") || "";
        const match = matches(query, text);
        book.hidden = !match;
        if (match) {
          visible++;
          shown++;
        }
      });
      section.hidden = visible === 0;
      section.querySelectorAll<HTMLElement>("details.shop-more > summary").forEach((sum) => {
        sum.hidden = searching;
      });
      section.querySelectorAll<HTMLDetailsElement>("details.shop-more").forEach((d) => {
        if (searching) {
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
    setNoMatch(searching && total > 0 && shown === 0);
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
