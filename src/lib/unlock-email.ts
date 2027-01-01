/**
 * P404: the email a parent gets the moment a kid unlocks a reward. A gift card reward is ordered next and a second
 * email says when it is ready. A custom reward (a treat, an outing, screen time) has no gift card behind it and no
 * second email, so it must not promise one: it says the reward is the parent's to give and where to mark it used.
 * Pure text, no database: the caller passes the cleaned kid name and the dashboard link.
 */
import { rewardDisplayName } from "./reward-text";

export function unlockEmailText(input: { kid: string; faceValue: string; rewardType: string; dashboardUrl: string }): string {
  const { kid, faceValue, rewardType, dashboardUrl } = input;
  const shownFace = rewardDisplayName(faceValue, rewardType);
  const head = `${kid} unlocked a reward: ${shownFace}\n\n`;
  if (rewardType === "gift_card" || rewardType === "robux" || rewardType === "clash_royale") {
    return (
      head +
      "We're getting the loot (a digital gift card) ready now. It will be ready soon, and we'll email you again when it is.\n\n" +
      `See it on your dashboard:\n${dashboardUrl}`
    );
  }
  return (
    head +
    `This one is yours to give. Once you've given it to ${kid}, tap "Reward used" next to it on your dashboard.\n\n` +
    `See it on your dashboard:\n${dashboardUrl}`
  );
}
