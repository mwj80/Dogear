/** P234-P239 (family book pricing, Matt Dec 9 2026): every family shop book costs the same, the family's first
 *  books are free, and a book a family has belongs to every kid in it. */

/** Price of any shop book (curated or imported from Project Gutenberg), from the family's LitLoot balance. */
export const SHOP_BOOK_PRICE_CENTS = 49;

/** Books each family gets free (counted per family, never per kid; the counter never goes down). */
export const FREE_FAMILY_BOOKS = 2;

/** Books every new kid starts with. In a family they become family books (not counted toward the free ones). */
export const STARTER_SLUGS = ["alice", "oz", "peter-pan"] as const;

export function centsText(cents: number) {
  return cents < 100 ? `${cents}¢` : `$${(cents / 100).toFixed(2)}`;
}

export function freeLeftText(freeLeft: number) {
  if (freeLeft <= 0) return "";
  return freeLeft === 1 ? "1 free book left" : `${freeLeft} free books left`;
}
