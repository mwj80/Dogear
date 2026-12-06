/**
 * Fraud limits for balance loads and gift-card payouts (P91). One place to tune.
 * Amounts are in cents. A "new family" is one whose first load is under
 * newFamilyDays old, or that has no load that has finished clearing yet.
 */
export const PAYOUT_RULES = {
  /** Hours a load must clear before it can pay for a gift card, for a new family. */
  holdHoursNewFamily: 24,
  /** Hours a load must clear for an established family. 0 means no hold at all. */
  holdHoursEstablished: 0,
  /** A family stays "new" until its first load is this many days old (and one load has cleared). */
  newFamilyDays: 30,
  /** Total loads allowed in the first fundingWindowDays after a family's first load. */
  newFamilyFundingCapCents: 15000,
  fundingWindowDays: 7,
  /** Gift-card face value a family can receive per day (America/New_York). */
  dailyPayoutCapCents: 5000,
  /** Each family's first gift card waits for an admin to approve it. The approval skips the funds hold. */
  firstPayoutReview: true
} as const;

/** "24 hours", "1 hour", "3 days": whole days read as days, anything else as hours. */
export function holdText(hours: number) {
  if (hours >= 24 && hours % 24 === 0) {
    const d = hours / 24;
    return d === 1 ? "1 day" : `${d} days`;
  }
  return hours === 1 ? "1 hour" : `${hours} hours`;
}

/** Copy shown to a kid while their gift card is held for any reason. */
export const KID_HELD_MESSAGE = "Your reward is on its way, a grown-up is checking it.";
