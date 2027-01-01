export const CURATED_REWARDS = [
  { id: "amazon-5", label: "Amazon $5", productId: "OKMHM2X2OHYV", amount: 5 },
  { id: "amazon-10", label: "Amazon $10", productId: "OKMHM2X2OHYV", amount: 10 },
  { id: "amazon-25", label: "Amazon $25", productId: "OKMHM2X2OHYV", amount: 25 },
  { id: "roblox-10", label: "Roblox $10", productId: "I8K50EV1RYKV", amount: 10 },
  { id: "roblox-25", label: "Roblox $25", productId: "I8K50EV1RYKV", amount: 25 },
  { id: "googleplay-5", label: "Google Play $5", productId: "SUCNT639A6H9", amount: 5 },
  { id: "googleplay-10", label: "Google Play $10", productId: "SUCNT639A6H9", amount: 10 },
  { id: "googleplay-25", label: "Google Play $25", productId: "SUCNT639A6H9", amount: 25 },
  { id: "nintendo-10", label: "Nintendo eShop $10", productId: "NL3PK5DA9OLR", amount: 10 },
  { id: "nintendo-20", label: "Nintendo eShop $20", productId: "NL3PK5DA9OLR", amount: 20 },
  { id: "xbox-5", label: "Xbox $5", productId: "7LTZASQ2T7T1", amount: 5 },
  { id: "xbox-10", label: "Xbox $10", productId: "7LTZASQ2T7T1", amount: 10 },
  { id: "xbox-25", label: "Xbox $25", productId: "7LTZASQ2T7T1", amount: 25 },
  { id: "playstation-25", label: "PlayStation Store $25", productId: "X3ZE6XLDA64X", amount: 25 },
  { id: "fortnite-15", label: "Fortnite $15", productId: "NG6PXLUAO32T", amount: 15 },
  { id: "fortnite-25", label: "Fortnite $25", productId: "NG6PXLUAO32T", amount: 25 },
  { id: "target-5", label: "Target $5", productId: "SRDHFATO9KHN", amount: 5 },
  { id: "target-10", label: "Target $10", productId: "SRDHFATO9KHN", amount: 10 },
  { id: "target-25", label: "Target $25", productId: "SRDHFATO9KHN", amount: 25 },
  { id: "barnes-5", label: "Barnes & Noble $5", productId: "VKURYR906AG9", amount: 5 },
  { id: "barnes-10", label: "Barnes & Noble $10", productId: "VKURYR906AG9", amount: 10 },
  { id: "barnes-25", label: "Barnes & Noble $25", productId: "VKURYR906AG9", amount: 25 },
  { id: "visa-5", label: "Visa $5", productId: "Q24BD9EZ332JT", amount: 5 },
  { id: "visa-10", label: "Visa $10", productId: "Q24BD9EZ332JT", amount: 10 },
  { id: "visa-25", label: "Visa $25", productId: "Q24BD9EZ332JT", amount: 25 },
  // P599: the custom option is a reward the parent gives. Its old label "Custom (no gift card)" is no longer used.
  { id: "custom", label: "Custom reward (you provide it)", productId: "", amount: 0 }
] as const;

export function curatedById(id: string) {
  return CURATED_REWARDS.find((r) => r.id === id);
}

export const GIFT_OPTIONS = CURATED_REWARDS.filter((r) => r.productId);

/** P171: the brand name for a Tremendous product id ("Visa", "Amazon"), or null if unknown. */
export function brandOfProduct(productId: string | null | undefined): string | null {
  if (!productId) return null;
  const hit = CURATED_REWARDS.find((r) => r.productId === productId);
  return hit ? hit.label.replace(/\s*\$\d+(\.\d+)?$/, "") : null;
}
