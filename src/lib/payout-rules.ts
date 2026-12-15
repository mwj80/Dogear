/**
 * Fraud limits for balance loads and gift-card payouts (P91). One place to tune.
 * Amounts are in cents. A "new family" is one whose first load is under
 * newFamilyDays old, or that has no load that has finished clearing yet.
 */
export const PAYOUT_RULES = {
  /** Hours a load must clear before it can pay for a gift card, for a new family. P529 (Matt, Dec 14): 7 days (was 24
   *  hours). Money a family adds during its first newFamilyDays (or before any of its loads has cleared) cannot buy gift
   *  cards until 7 days after that payment. Older families keep holdHoursEstablished / newCardHoldHours. */
  holdHoursNewFamily: 168,
  /** A first-week load over newFamilyFundingCapCents waits until the funding window ends plus these hours (and never less
   *  than holdHoursNewFamily after the payment). P529 keeps this at the old 24 so the over-cap rule is otherwise unchanged. */
  overCapExtraHours: 24,
  /** Hours a load must clear for an established family. 0 means no hold at all. */
  holdHoursEstablished: 0,
  /** A family stays "new" until its first load is this many days old (and one load has cleared). */
  newFamilyDays: 7,
  /** Total loads allowed in the first fundingWindowDays after a family's first load. */
  newFamilyFundingCapCents: 15000,
  fundingWindowDays: 7,
  /** Gift-card face value a family can receive per day (America/New_York). */
  dailyPayoutCapCents: 5000,
  /** Each family's first gift card waits for an admin to approve it. The approval skips the funds hold. */
  firstPayoutReview: true,
  // P103 (Matt, Dec 6): extra protection once a family is past newFamilyDays (first load older than that).
  /** Hours a load waits before it can pay for gift cards when it came from a card this family never loaded with before. */
  newCardHoldHours: 72,
  /** Gift cards of this face value (cents) or more wait for an admin, like the first card. Exactly this amount is reviewed (Matt, P104). */
  reviewAtOrAboveCents: 2500,
  /** Site-wide: gift cards ordered across all families per America/New_York day. A card that would go over waits in the queue. */
  siteDailyPayoutCapCents: 50000,
  // P188 (Matt, Dec 9): new-family payout limits.
  /** Gift cards ordered per America/New_York day across all families whose first load is under newFamilyDays old. A card that would go over waits in the queue. */
  newFamiliesDailyPayoutCapCents: 15000,
  /** Every Visa gift card waits for an admin until the family's first load is this many days old (any amount). */
  visaReviewUntilFamilyDays: 30,
  // P189 (Matt, Dec 9): older-family limits.
  /** Gift cards ordered for one family in any rolling 7 days, until its first load is weeklyCapRaiseAtFamilyDays old. A card that would go over waits in the queue. */
  weeklyPayoutCapCents: 20000,
  /** The same rolling 7-day ceiling once the family's first load is weeklyCapRaiseAtFamilyDays old. */
  weeklyPayoutCapOlderCents: 25000,
  weeklyCapRaiseAtFamilyDays: 60,
  /**
   * A load from a family past newFamilyDays goes to admin review when it is more than
   * loadReviewMultiple times the family's usual load and at least loadReviewMinCents. Usual load =
   * the median of the family's earlier loads (not counting loads still under review). A family's
   * first load has no history and is not reviewed. Until approved the load cannot pay for gift cards.
   */
  loadReviewMultiple: 2,
  loadReviewMinCents: 10000
} as const;

/**
 * P185 (Matt, Dec 9): reused-reading limits. A paid reward costs the family balance or orders a gift
 * card (cost above 0, or a gift card / Robux / Clash Royale type); a free custom note is not paid.
 */
export const REWARD_LIMITS = {
  /** Active (not yet unlocked) paid rewards one kid can have at a time. */
  maxActivePaidPerKid: 3,
  /** Paid rewards one kid can unlock per America/New_York day. One more waits, still active, for the next day. */
  maxPaidUnlocksPerKidPerDay: 2
} as const;
export const PAID_REWARD_TYPES = ["gift_card", "robux", "clash_royale"] as const;

/** P109: most kids one household can have. */
export const MAX_KIDS_PER_HOUSEHOLD = 10;

/** "24 hours", "1 hour", "3 days": whole days read as days, anything else as hours. */
export function holdText(hours: number) {
  if (hours >= 24 && hours % 24 === 0) {
    const d = hours / 24;
    return d === 1 ? "1 day" : `${d} days`;
  }
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/** P529: the line under "Added $X" telling the parent when that payment can pay for gift card rewards, in ET. */
export function usableForRewardsText(at: string | Date) {
  const d = new Date(at);
  const day = d.toLocaleDateString("en-US", { timeZone: "America/New_York", weekday: "long", month: "long", day: "numeric" });
  const time = d.toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
  return `You can use this money for gift card rewards starting ${day} at ${time} ET.`;
}

/** Copy shown to a kid while their gift card is held for any reason. */
export const KID_HELD_MESSAGE = "Your reward is on its way, a grown-up is checking it.";

/** P216: the gift card markup an admin can set (a $5 card costs the card amount times this). The floor is the one
 *  the code always had (1.00); the cap stops a typo such as 12 from pricing every new gift card reward at 12x. */
export const GIFT_MULTIPLIER_LIMITS = { min: 1, max: 5 } as const;
