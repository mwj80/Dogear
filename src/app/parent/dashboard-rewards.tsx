// P552: the Rewards card of the parent dashboard, moved as-is from page.tsx.
import { SubmitButton } from "@/app/submit-button";
import { PAYOUT_RULES } from "@/lib/payout-rules";
import CopyCode from "@/app/copy-code";
import { retryRelease } from "./retry-release";
import { returnReleaseToBalance } from "./return-release";
import { chooseFailedCard } from "./choose-failed-card";
import { restoreRewardUsed } from "./kid/actions";
import { dayOfIn } from "@/lib/today";
import { decodeEscapes, rewardDisplayName } from "@/lib/reward-text";
import { cardChoicesFor, money, copyHelpText, type DashRecentUnlock, type DashUsedReward, type DashRelease } from "./dashboard-shared";

export function DashboardRewards({ dbError, familyZone, recentUnlocks, releases, usedRewards }: {
  dbError: string | null;
  familyZone: string;
  recentUnlocks: DashRecentUnlock[];
  releases: DashRelease[];
  usedRewards: DashUsedReward[];
}) {
  return (
    <>
      {!dbError && (releases.length > 0 || usedRewards.length > 0 || recentUnlocks.length > 0) && (
        <div className="card" id="reward-releases" style={{ borderColor: "#d32f2f" }}>
          <h2>Rewards</h2>
          {releases.length > 0 && (
            <>
              {/* P438 (Matt, Dec 13): the help text names the button as the button labels itself: "Copy Link" for a link, "Copy Code" for a code. */}
              <p className="muted">{copyHelpText(releases)}</p>
              <ul className="reward-list">
                {releases.map((release) => (
                  <li key={release.id}>
                    {release.display_name}
                    {" · "}
                    {decodeEscapes(release.face_value)}
                    {" · "}
                    {release.provider === "roblox" || release.provider === "clash_royale" ? "Loot" : "Loot"}
                    {" · "}
                    <span style={{ textTransform: "capitalize" }}>{release.status === "pending" || (release.status === "unmatched" && !!release.code) ? "Ready" : release.status === "held" ? "On hold" : release.status.replace(/_/g, " ")}</span>
                    {release.status === "held" ? (
                      <>
                        {" · "}
                        <span className="muted">
                          {release.identifier === "first_review"
                            ? "Your family's first loot gets a quick check by LitLoot before it's sent."
                            : release.identifier === "clearing"
                              ? `New funds are clearing${release.held_until ? `; it sends after ${new Date(release.held_until).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : ""}.`
                              : release.identifier === "daily_cap"
                                ? `Daily loot limit (${`$${(PAYOUT_RULES.dailyPayoutCapCents / 100).toFixed(0)}`}) reached; it sends tomorrow.`
                                : release.identifier === "review"
                                  ? Number(release.amount_cents ?? 0) > 0 && Number(release.amount_cents) < PAYOUT_RULES.reviewAtOrAboveCents
                                    ? `Loot gets a quick check by LitLoot before it's sent: every loot reward during a family's first ${PAYOUT_RULES.newFamilyDays} days, and Visa cards during the first ${PAYOUT_RULES.visaReviewUntilFamilyDays} days.`
                                    : `Loot of ${`$${(PAYOUT_RULES.reviewAtOrAboveCents / 100).toFixed(0)}`} or more gets a quick check by LitLoot before they're sent.`
                                  : release.identifier === "weekly_cap"
                                    ? `Weekly loot limit reached; it sends${release.held_until ? ` after ${new Date(release.held_until).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : " later"}.`
                                  : release.identifier === "load_review"
                                    ? "Your latest balance load is larger than usual and gets a quick check by LitLoot first; the loot sends once it's approved."
                                  : release.identifier === "new_family_cap"
                                    ? "LitLoot limits loot for new families each day; it sends tomorrow."
                                  : release.identifier === "site_cap"
                                    ? "LitLoot has sent a lot of loot today; it sends tomorrow."
                                    : "Being checked before it's sent."}
                        </span>
                      </>
                    ) : release.status === "ordering" ? (
                      <>
                        {" · "}
                        <span className="muted">Still creating the loot.</span>
                      </>
                    ) : release.status === "awaiting_funds" ? (
                      <>
                        {" · "}
                        <span className="muted">Reward unlocked — needs more funds. Add funds to release the loot.</span>
                      </>
                    ) : release.status === "failed" ? (
                      <>
                        {" · "}
                        <span className="muted">
                          {release.identifier === "needs_product"
                            ? cardChoicesFor(release).length > 0
                              ? "This reward unlocked without a loot choice. Pick the loot to send; it costs what was already charged."
                              : "This reward unlocked without a loot choice, and an unlocked reward can't be edited. Email admin@litloot.net and we'll sort it out."
                            : release.identifier === "product_chosen"
                              ? "Loot chosen. Press Retry to create it."
                            : release.identifier === "needs_email"
                              ? "A parent email is needed before the loot can be created."
                              : "Loot couldn't be created, retry"}
                        </span>
                        {" "}
                        {release.identifier === "needs_product" ? (
                          cardChoicesFor(release).length > 0 ? (
                            <form action={chooseFailedCard.bind(null, release.id)} style={{ display: "inline" }}>
                              <select name="curated_id" aria-label="Loot" defaultValue={cardChoicesFor(release)[0].id}>
                                {cardChoicesFor(release).map((o) => (
                                  <option key={o.id} value={o.id}>{o.label}</option>
                                ))}
                              </select>
                              {" "}
                              <SubmitButton className="btn btn-sm">Choose loot</SubmitButton>
                            </form>
                          ) : null
                        ) : (
                          <>
                            <form action={retryRelease.bind(null, release.id)} style={{ display: "inline" }}>
                              <SubmitButton className="btn btn-sm" pendingLabel="Retrying…">Retry</SubmitButton>
                            </form>
                            {/* P342: give up on this card and get its cost back; a confirm step first. */}
                            {!release.code && release.return_cents != null && (
                              <details style={{ display: "inline-block", marginLeft: "0.4rem", verticalAlign: "top" }}>
                                <summary className="btn secondary btn-sm">Return to balance</summary>
                                <form action={returnReleaseToBalance.bind(null, release.id)} style={{ marginTop: "0.35rem" }}>
                                  <span className="muted">
                                    Cancel this loot and put {money(Math.max(0, Number(release.return_cents)))} back in your balance? This can&apos;t be undone.
                                  </span>
                                  {" "}
                                  <SubmitButton className="btn btn-sm" pendingLabel="Returning…">Yes, return {money(Math.max(0, Number(release.return_cents)))}</SubmitButton>
                                </form>
                              </details>
                            )}
                          </>
                        )}
                      </>
                    ) : release.code ? (
                      <>
                        {" · "}
                        <CopyCode code={release.code} />
                        {(release.status === "pending" || release.status === "unmatched") && (
                          <form action="/parent/reward-used" method="post" style={{ display: "inline", marginLeft: "0.4rem" }}>
                            <input type="hidden" name="release_id" value={release.id} />
                            <SubmitButton className="btn secondary btn-sm" pendingLabel="Saving…" aria-label={"Reward used: " + rewardDisplayName(release.face_value, release.reward_type)}>Reward used</SubmitButton>
                          </form>
                        )}
                      </>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          )}
          {recentUnlocks.length > 0 && (
            <>
              <p className="unlocked" style={{ margin: "0.6rem 0 0.35rem" }}>Recent unlocks</p>
              <ul className="reward-list">
                {recentUnlocks.map((item) => (
                  <li key={item.id} className="unlocked">
                    {item.display_name} unlocked {rewardDisplayName(item.face_value, item.reward_type)}
                    {" · "}
                    {dayOfIn(familyZone, item.unlocked_at)}
                    {item.cost_cents === 0 && !item.has_release && (
                      <form action="/parent/reward-used" method="post" style={{ display: "inline", marginLeft: "0.4rem" }}>
                        <input type="hidden" name="reward_id" value={item.id} />
                        <SubmitButton className="btn secondary btn-sm" pendingLabel="Saving…" aria-label={"Reward used: " + rewardDisplayName(item.face_value, item.reward_type)}>Reward used</SubmitButton>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </>
          )}
          {usedRewards.length > 0 && (
            <details>
              <summary>Used rewards ({usedRewards.length})</summary>
              <ul className="reward-list">
                {usedRewards.map((item) => (
                  <li key={item.id}>
                    {item.display_name} · {rewardDisplayName(item.face_value, item.reward_type)}
                    {" · unlocked "}{dayOfIn(familyZone, item.unlocked_at)}
                    {item.used_at ? ` · used ${dayOfIn(familyZone, item.used_at)}` : ""}
                    {item.code && (
                      <>
                        {" · "}
                        <CopyCode code={item.code} />
                      </>
                    )}
                    <form action={restoreRewardUsed} style={{ display: "inline", marginLeft: "0.4rem" }}>
                      <input type="hidden" name="reward_id" value={item.id} />
                      <SubmitButton className="btn secondary btn-sm" pendingLabel="Moving…" aria-label={"Move back: " + rewardDisplayName(item.face_value, item.reward_type)}>Move back</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
