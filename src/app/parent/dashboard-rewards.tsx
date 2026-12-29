// P552: the Rewards card of the parent dashboard, moved as-is from page.tsx.
import { SubmitButton } from "@/app/submit-button";
import { PAYOUT_RULES } from "@/lib/payout-rules";
import CopyCode from "@/app/copy-code";
import { retryRelease } from "./retry-release";
import { returnReleaseToBalance } from "./return-release";
import { chooseFailedCard } from "./choose-failed-card";
import { restoreRewardUsed } from "./kid/actions";
import { dayOfIn } from "@/lib/today";
import { decodeEscapes } from "@/lib/reward-text";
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
                    {release.provider === "roblox" || release.provider === "clash_royale" ? "Gift card" : "Gift card"}
                    {" · "}
                    <span style={{ textTransform: "capitalize" }}>{release.status === "pending" || (release.status === "unmatched" && !!release.code) ? "Ready" : release.status === "held" ? "On hold" : release.status.replace(/_/g, " ")}</span>
                    {release.status === "held" ? (
                      <>
                        {" · "}
                        <span className="muted">
                          {release.identifier === "first_review"
                            ? "Your family's first gift card gets a quick check by LitLoot before it's sent."
                            : release.identifier === "clearing"
                              ? `New funds are clearing${release.held_until ? `; it sends after ${new Date(release.held_until).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : ""}.`
                              : release.identifier === "daily_cap"
                                ? `Daily gift card limit (${`$${(PAYOUT_RULES.dailyPayoutCapCents / 100).toFixed(0)}`}) reached; it sends tomorrow.`
                                : release.identifier === "review"
                                  ? Number(release.amount_cents ?? 0) > 0 && Number(release.amount_cents) < PAYOUT_RULES.reviewAtOrAboveCents
                                    ? `Gift cards get a quick check by LitLoot before they're sent: every card during a family's first ${PAYOUT_RULES.newFamilyDays} days, and Visa cards during the first ${PAYOUT_RULES.visaReviewUntilFamilyDays} days.`
                                    : `Gift cards of ${`$${(PAYOUT_RULES.reviewAtOrAboveCents / 100).toFixed(0)}`} or more get a quick check by LitLoot before they're sent.`
                                  : release.identifier === "weekly_cap"
                                    ? `Weekly gift card limit reached; it sends${release.held_until ? ` after ${new Date(release.held_until).toLocaleDateString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" })}` : " later"}.`
                                  : release.identifier === "load_review"
                                    ? "Your latest balance load is larger than usual and gets a quick check by LitLoot first; the card sends once it's approved."
                                  : release.identifier === "new_family_cap"
                                    ? "LitLoot limits gift cards for new families each day; it sends tomorrow."
                                  : release.identifier === "site_cap"
                                    ? "LitLoot has sent a lot of gift cards today; it sends tomorrow."
                                    : "Being checked before it's sent."}
                        </span>
                      </>
                    ) : release.status === "ordering" ? (
                      <>
                        {" · "}
                        <span className="muted">Still creating the gift card.</span>
                      </>
                    ) : release.status === "awaiting_funds" ? (
                      <>
                        {" · "}
                        <span className="muted">Reward unlocked — needs more funds. Add funds to release the gift card.</span>
                      </>
                    ) : release.status === "failed" ? (
                      <>
                        {" · "}
                        <span className="muted">
                          {release.identifier === "needs_product"
                            ? cardChoicesFor(release).length > 0
                              ? "This reward unlocked without a gift card choice. Pick the card to send; it costs what was already charged."
                              : "This reward unlocked without a gift card choice, and an unlocked reward can't be edited. Email admin@litloot.net and we'll sort it out."
                            : release.identifier === "product_chosen"
                              ? "Gift card chosen. Press Retry to create it."
                            : release.identifier === "needs_email"
                              ? "A parent email is needed before the gift card can be created."
                              : "Gift card couldn't be created, retry"}
                        </span>
                        {" "}
                        {release.identifier === "needs_product" ? (
                          cardChoicesFor(release).length > 0 ? (
                            <form action={chooseFailedCard.bind(null, release.id)} style={{ display: "inline" }}>
                              <select name="curated_id" aria-label="Gift card" defaultValue={cardChoicesFor(release)[0].id}>
                                {cardChoicesFor(release).map((o) => (
                                  <option key={o.id} value={o.id}>{o.label}</option>
                                ))}
                              </select>
                              {" "}
                              <button type="submit" className="btn btn-sm">Choose card</button>
                            </form>
                          ) : null
                        ) : (
                          <>
                            <form action={retryRelease.bind(null, release.id)} style={{ display: "inline" }}>
                              <button type="submit" className="btn btn-sm">Retry</button>
                            </form>
                            {/* P342: give up on this card and get its cost back; a confirm step first. */}
                            {!release.code && release.return_cents != null && (
                              <details style={{ display: "inline-block", marginLeft: "0.4rem", verticalAlign: "top" }}>
                                <summary className="btn secondary btn-sm">Return to balance</summary>
                                <form action={returnReleaseToBalance.bind(null, release.id)} style={{ marginTop: "0.35rem" }}>
                                  <span className="muted">
                                    Cancel this gift card and put {money(Math.max(0, Number(release.return_cents)))} back in your balance? This can&apos;t be undone.
                                  </span>
                                  {" "}
                                  <button type="submit" className="btn btn-sm">Yes, return {money(Math.max(0, Number(release.return_cents)))}</button>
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
                            <SubmitButton className="btn secondary btn-sm" pendingLabel="Saving…">Reward used</SubmitButton>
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
                    {item.display_name} unlocked {decodeEscapes(item.face_value)}
                    {" · "}
                    {dayOfIn(familyZone, item.unlocked_at)}
                    {item.cost_cents === 0 && !item.has_release && (
                      <form action="/parent/reward-used" method="post" style={{ display: "inline", marginLeft: "0.4rem" }}>
                        <input type="hidden" name="reward_id" value={item.id} />
                        <SubmitButton className="btn secondary btn-sm" pendingLabel="Saving…">Reward used</SubmitButton>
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
                    {item.display_name} · {decodeEscapes(item.face_value)}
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
                      <button type="submit" className="btn secondary btn-sm">Move back</button>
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
