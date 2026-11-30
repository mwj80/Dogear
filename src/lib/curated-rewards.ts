// Only products with real Tremendous product IDs.
// Roblox, Google Play, Target, and Starbucks previously used placeholders
// and would fail when ordering. Expand once sandbox catalog IDs are confirmed.
export const CURATED_REWARDS = [
  { id: "amazon-5", label: "Amazon $5", productId: "OKMHM2X2OHYV", amount: 5 },
  { id: "amazon-10", label: "Amazon $10", productId: "OKMHM2X2OHYV", amount: 10 },
  { id: "visa-5", label: "Visa $5", productId: "Q24BD9EZ332JT", amount: 5 },
  { id: "visa-10", label: "Visa $10", productId: "Q24BD9EZ332JT", amount: 10 },
  { id: "custom", label: "Custom (no gift card)", productId: "", amount: 0 }
] as const;

export function curatedById(id: string) {
  return CURATED_REWARDS.find((r) => r.id === id);
}

export const GIFT_OPTIONS = CURATED_REWARDS.filter((r) => r.productId);
