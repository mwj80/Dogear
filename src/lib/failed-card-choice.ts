import { GIFT_OPTIONS } from "./curated-rewards";

/**
 * P180: a gift card reward that unlocked without a card choice fails as "needs_product", and an
 * unlocked reward cannot be edited. The parent may pick the card for that one failed reward, but
 * only from the cards whose normal price is exactly what was already charged for it, and never a
 * card worth more than the amount recorded at unlock. Nothing is ordered here: the parent presses
 * Retry, which goes through the usual review, funds hold and caps.
 */
export type FailedCardFacts = {
  rewardType: string;
  hasProduct: boolean;
  costCents: number;
  spentCents: number;
  adjustedCents: number;
  shortfallCents: number;
  amountCents: number;
  giftMultiplier: number;
};

export function failedCardChoices(f: FailedCardFacts) {
  if (f.rewardType !== "gift_card" || f.hasProduct) return [];
  const cost = Number(f.costCents);
  if (!Number.isInteger(cost) || cost <= 0) return [];
  // Fully paid at unlock, nothing given back since, nothing still owed.
  if (Number(f.shortfallCents) !== 0 || Number(f.adjustedCents) !== 0 || Number(f.spentCents) !== cost) return [];
  const mult = Number(f.giftMultiplier);
  if (!Number.isFinite(mult) || mult <= 0) return [];
  const cap = Number(f.amountCents) || 0;
  return GIFT_OPTIONS.filter(
    (o) => Math.round(o.amount * mult * 100) === cost && (cap <= 0 || o.amount * 100 <= cap)
  );
}
