/** P234-P239 (family book pricing, Matt Dec 9 2026): every family shop book costs the same, the family's first
 *  books are free, and a book a family has belongs to every kid in it. */

/** Price of any shop book (curated or imported from Project Gutenberg), from the family's LitLoot balance. */
export const SHOP_BOOK_PRICE_CENTS = 49;

/** Books each family gets free (counted per family, never per kid; the counter never goes down). */
export const FREE_FAMILY_BOOKS = 2;

/** P550 (Matt, Dec 15; LIT-105a): class copies are given only once a class has enrolled kids from at least this many
 *  different parent households (a teen with no linked parent does not count). Below that, an assigned book works as it
 *  did before Dec 9: the kid sees "ask a parent", or a buy link if allowed. Copies a kid already has are never taken
 *  back by this rule; only new grants check it (assignment-books.ts, and grantClassBooks in family-books.ts). */
export const CLASS_COPY_MIN_HOUSEHOLDS = 3;

/** Books every new kid starts with. In a family they become family books (not counted toward the free ones). */
export const STARTER_SLUGS = ["alice", "oz", "peter-pan"] as const;

export function centsText(cents: number) {
  return cents < 100 ? `${cents}¢` : `$${(cents / 100).toFixed(2)}`;
}

/** Dollars for display. A negative amount (a balance below zero after a refund or dispute, or "left over" when active
 *  rewards are promised more than the balance) reads "-$12.50", not "$-12.50". Amounts of zero or more are unchanged. */
export function moneyText(cents: number) {
  return cents < 0 ? `-$${(Math.abs(cents) / 100).toFixed(2)}` : `$${(cents / 100).toFixed(2)}`;
}

export function freeLeftText(freeLeft: number) {
  if (freeLeft <= 0) return "";
  return freeLeft === 1 ? "1 free book left" : `${freeLeft} free books left`;
}
