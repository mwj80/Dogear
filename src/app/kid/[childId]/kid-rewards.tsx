// P553: the Rewards card of Kid Home and its criteriaLabel helper, moved as-is from page.tsx.
import { SubmitButton } from "@/app/submit-button";
import { hideReward, unhideReward } from "./reward-actions";
import { streakEndingToday } from "@/lib/check-unlocks";
import { dayOfIn } from "@/lib/today";
import { countText, pagesText } from "@/lib/goal-pages";
import { KID_HELD_MESSAGE } from "@/lib/payout-rules";
import { bookPercent, goalProgressLabel } from "@/lib/progress-pct";
import { KID_DAILY_LIMIT_MESSAGE, waitingOnDailyLimit } from "@/lib/daily-unlock-wait";
import CopyCode from "@/app/copy-code";
import { rewardDisplayName } from "@/lib/reward-text";
import type { KidLogRow, KidProgressRow, KidRewardRow, KidRow } from "./kid-home-types";

function criteriaLabel(
  type: string,
  pages: number | null,
  title: string | null,
  scope: string,
  mode: string | null,
  days: number | null
) {
  if (type === "daily_streak") {
    const where = scope === "any" ? "in any book" : `in ${title}`;
    return `reading ${countText(pages, "page")} a day for ${countText(days, "day")} ${where}`;
  }
  if (scope === "any") return `reading ${pagesText(Number(pages))} in any book`;
  if (type === "finish_book") return `finishing ${title}`;
  if (mode === "read") return `reading ${pagesText(Number(pages))} in ${title}`;
  return `reaching page ${pages} in ${title}`;
}

export function KidRewards({ across, byBook, hidden, kid, log, paidToday, passingCheck, progressByBook, rewards, timeZone, today, visible }: {
  across: number;
  byBook: Map<string, number>;
  hidden: KidRewardRow[];
  kid: KidRow;
  log: KidLogRow[];
  paidToday: number;
  passingCheck: Set<string>;
  progressByBook: Map<string, KidProgressRow>;
  rewards: KidRewardRow[];
  timeZone: string;
  today: string;
  visible: KidRewardRow[];
}) {
  return (
    <>
      <div className="card">
        <h2>Rewards</h2>
        {rewards.length === 0 ? (
          <p className="muted">
            {kid.household_id
              ? "No rewards yet. A parent can add one from the Rewards page."
              : "No rewards yet. Rewards appear after a parent links this account with your link code."}
          </p>
        ) : (
          <>
            {visible.map((reward) => {
            const target =
              reward.criteria_type === "daily_streak"
                ? Number(reward.days ?? 0)
                : reward.criteria_type === "finish_book"
                  ? Number(progressByBook.get(reward.book_id ?? "")?.total_locations ?? 0)
                  : Number(reward.pages ?? 0);
            let current = 0;
            if (reward.criteria_type === "daily_streak") {
              const source = new Map<string, number>();
              for (const entry of log) {
                if (reward.scope === "any" || entry.book_id === reward.book_id) {
                  source.set(entry.day, (source.get(entry.day) ?? 0) + Number(entry.pages));
                }
              }
              current = streakEndingToday(source, today, Number(reward.pages ?? 0));
            } else if (reward.criteria_type === "finish_book") {
              current = Number(progressByBook.get(reward.book_id ?? "")?.max_location ?? 0);
            } else if (reward.scope === "any") {
              current = across;
            } else if (reward.mode === "read") {
              current = byBook.get(reward.book_id ?? "") ?? 0;
            } else {
              current = Number(progressByBook.get(reward.book_id ?? "")?.max_location ?? 0);
            }
            if (reward.mode === "read" || reward.scope === "any") {
              current = Math.max(0, current - Number(reward.pages_at_create ?? 0));
            }
            if (reward.criteria_type === "daily_streak" && reward.created_at) {
              const since = dayOfIn(timeZone, reward.created_at);
              const source = new Map<string, number>();
              for (const entry of log) {
                if (entry.day < since) continue;
                if (reward.scope === "any" || entry.book_id === reward.book_id) {
                  source.set(entry.day, (source.get(entry.day) ?? 0) + Number(entry.pages));
                }
              }
              current = streakEndingToday(source, today, Number(reward.pages ?? 0));
            }
            const shown = target > 0 ? Math.min(current, target) : current;
            const fill = reward.criteria_type === "finish_book"
              ? bookPercent(current, target)
              : target > 0 ? Math.round((shown / target) * 100) : 0;
            const unlocked = reward.status === "unlocked";
            const fillClass = fill < 40 ? "low" : fill < 75 ? "mid" : "";
            return (
              <div key={reward.id} className={`reward-card${unlocked ? " unlocked" : ""}`}>
                <p className="reward-card-title">
                  {rewardDisplayName(reward.face_value, reward.reward_type)}
                </p>
                <p className="reward-card-status muted" style={{ marginBottom: "0.35rem" }}>
                  {criteriaLabel(reward.criteria_type, reward.pages, reward.title, reward.scope, reward.mode, reward.days)}
                </p>
                <p className={unlocked ? "unlocked" : "muted"} style={{ margin: "0 0 0.2rem", fontSize: "0.85rem" }}>
                  {unlocked
                    ? `Unlocked ${dayOfIn(timeZone, reward.unlocked_at)}`
                    : reward.criteria_type === "finish_book"
                      ? goalProgressLabel("finish_book", current, target)
                      : `${shown} / ${target || "?"}`}
                </p>
                {!unlocked && target > 0 && (
                  <>
                    <div className="progress-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={fill} aria-label={rewardDisplayName(reward.face_value, reward.reward_type) + " progress"}>
                      <div className={`progress-fill ${fillClass}`} style={{ width: `${fill}%` }} />
                    </div>
                    {/* P587: a finish-the-book reward already shows its percent above the bar, so it is not repeated here. */}
                    {reward.criteria_type !== "finish_book" && (
                      <div style={{ display: "block", marginTop: "0.35rem", fontSize: "0.75rem", color: "var(--muted)", textAlign: "right" }}>{fill}%</div>
                    )}
                  </>
                )}
                {waitingOnDailyLimit(reward, passingCheck.has(reward.id), paidToday) && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>{KID_DAILY_LIMIT_MESSAGE}</p>
                )}
                {unlocked && reward.code && kid.show_reward_codes && (
                  <p style={{ margin: "0.45rem 0 0" }}>
                    {/^https?:\/\//.test(reward.code) ? (
                      <a className="btn" href={reward.code} target="_blank" rel="noopener noreferrer">Open loot</a>
                    ) : (
                      <CopyCode code={reward.code} />
                    )}
                  </p>
                )}
                {unlocked && reward.release_status === "held" && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>{KID_HELD_MESSAGE}</p>
                )}
                {/* P427: with codes shown to the kid, say why a gift card isn't here yet (display only; held keeps its own line). */}
                {unlocked && kid.show_reward_codes && (reward.release_status === "ordering" || reward.release_status === "awaiting_funds") && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>Your loot is on its way.</p>
                )}
                {unlocked && kid.show_reward_codes && (reward.release_status === "failed" || reward.release_status === "canceled") && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>Ask a parent about this reward.</p>
                )}
                {unlocked && !kid.show_reward_codes && reward.release_status !== "held" && (
                  <p className="muted" style={{ margin: "0.45rem 0 0" }}>Unlocked — ask a parent</p>
                )}
                {/* P340: only once the gift card is ready (or for a reward with no gift card); it just hides the card here.
                    P419: also when the gift card was canceled (rejected or its cost returned), which is final, so the card
                    no longer stays on the kid's list for good. */}
                {unlocked && (reward.release_status == null || reward.release_status === "pending" || (reward.release_status === "unmatched" && !!reward.code) || reward.release_status === "sent" || reward.release_status === "canceled") && (
                  <form action={hideReward.bind(null, kid.id, reward.id)} style={{ marginTop: "0.45rem" }}>
                    <SubmitButton className="btn secondary btn-sm" pendingLabel="Saving…" aria-label={"Reward used: " + rewardDisplayName(reward.face_value, reward.reward_type)}>Reward used</SubmitButton>
                  </form>
                )}
              </div>
            );
          })}
                {hidden.length > 0 && (
                  <details style={{ marginTop: "0.75rem" }}>
                    <summary>Used rewards ({hidden.length})</summary>
                    {hidden.map((reward) => (
                      <div key={reward.id} className="reward-card unlocked" style={{ marginTop: "0.5rem" }}>
                        <p className="reward-card-title">{rewardDisplayName(reward.face_value, reward.reward_type)}</p>
                        <p className="muted" style={{ margin: "0.2rem 0" }}>Unlocked {dayOfIn(timeZone, reward.unlocked_at)}</p>
                        {reward.code && kid.show_reward_codes && (
                          <p style={{ margin: "0.45rem 0 0" }}>
                            {/^https?:\/\//.test(reward.code) ? (
                              <a className="btn" href={reward.code} target="_blank" rel="noopener noreferrer">Open loot</a>
                            ) : (
                              <CopyCode code={reward.code} />
                            )}
                          </p>
                        )}
                        <form action={unhideReward.bind(null, kid.id, reward.id)} style={{ marginTop: "0.45rem" }}>
                          <button type="submit" className="btn secondary btn-sm" aria-label={"Show again: " + rewardDisplayName(reward.face_value, reward.reward_type)}>Show again</button>
                        </form>
                      </div>
                    ))}
                  </details>
                )}
            </>
        )}
      </div>
    </>
  );
}
