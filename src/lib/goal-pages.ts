// The reader's default screens-per-location is 3.2. Copy rounds that to about 3.
// Do not show 3.2, and do not multiply any displayed number by it.
export const GOAL_PAGES_NOTE =
  "Goal pages are bigger than e-reader pages: 1 goal page ≈ 3 pages in the reader.";

export function pagesText(n: number) {
  return n === 1 ? "1 page" : `${n} pages`;
}

export const MAX_GOAL_PAGES = 5000;

// P92: paid rewards (cost > 0) need a real goal. Free/custom rewards are unchanged.
export const PAID_MIN_GOAL_PAGES = 20;
