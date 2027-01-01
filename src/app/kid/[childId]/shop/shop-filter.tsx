"use client";

import { useEffect, useRef, useState } from "react";
import { cleanShopQuery, shopBookMatches, type ShopSearchBook } from "@/lib/shop-search";

/**
 * P594: display only. Filters the shop books already on the page by title or author as the kid types in the
 * shop's existing search box (input[name=q]), with no server request. Pressing Search still runs the
 * existing server search. Each book card carries data-shop-text; each genre section data-shop-section.
 * Purchase forms inside the cards are untouched.
 * P596: matching ignores accents, apostrophe/quote style and case, and the search text includes the series name.
 * P597: uses the same matcher, cleanup and 100-character cap as the server search; series numbers are included.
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
    const cleaned = cleanShopQuery(query);
    const searching = cleaned.length > 0;
    let shown = 0;
    let total = 0;
    root.querySelectorAll<HTMLElement>("[data-shop-section]").forEach((section) => {
      let visible = 0;
      section.querySelectorAll<HTMLElement>("[data-shop-book]").forEach((book) => {
        total++;
        const fields = JSON.parse(book.getAttribute("data-shop-fields") || "{}") as Partial<ShopSearchBook>;
        const match = shopBookMatches(cleaned, {
          title: fields.title || "",
          author: fields.author || "",
          series: fields.series ?? null,
          series_number: fields.series_number ?? null
        });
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
          <p>No books match “{cleanShopQuery(query)}”.</p>
          <p className="muted">Try a different title or author.</p>
        </div>
      )}
    </div>
  );
}
