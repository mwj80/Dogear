"use client";

import { useMemo, useState } from "react";
import { removeReward, updateReward } from "./actions";
import { SubmitButton } from "../submit-button";
import { CURATED_REWARDS, GIFT_OPTIONS } from "@/lib/curated-rewards";
import { GOAL_PAGES_NOTE, MAX_GOAL_PAGES } from "@/lib/goal-pages";
import { rewardDisplayName } from "@/lib/reward-text";
import type { RewardEditValues } from "@/lib/reward-form-state";

type Reward = {
  id: string;
  face_value: string;
  status: string;
  criteria_type: string;
  scope: string;
  pages: number | null;
  days: number | null;
  mode: string | null;
  reward_type?: string;
  product_id?: string | null;
  product_amount?: number | null;
};

export default function RewardEditor({
  reward,
  markup = 1.2,
  error = "",
  defaults = {}
}: {
  reward: Reward;
  markup?: number;
  /** P179: a failed save comes back open, with its message and the values the parent entered. */
  error?: string;
  defaults?: Partial<RewardEditValues>;
}) {
  const [open, setOpen] = useState(Boolean(error));
  // Cleared when the parent saves again; a new failure comes back as a fresh editor with its message.
  const [shownError, setShownError] = useState(error);
  const initialGoal =
    reward.criteria_type === "daily_streak"
      ? "streak"
      : reward.criteria_type === "finish_book"
        ? "finish"
        : reward.mode === "read" || reward.scope === "any"
          ? "read"
          : "reach";
  const offered = reward.scope === "any" ? ["read", "streak"] : ["reach", "read", "finish", "streak"];
  const [goal, setGoal] = useState<string>(defaults.goal && offered.includes(defaults.goal) ? defaults.goal : initialGoal);
  const currentCard = CURATED_REWARDS.find((item) => item.productId === reward.product_id && item.amount === reward.product_amount)?.id || "";
  const enteredCard = defaults.gift && GIFT_OPTIONS.some((item) => item.id === defaults.gift) ? defaults.gift : "";
  const [cardId, setCardId] = useState(enteredCard || currentCard);
  const cardLabel = CURATED_REWARDS.find((item) => item.id === cardId)?.label || reward.face_value;

  const goals = useMemo(
    () =>
      reward.scope === "any"
        ? [
            { value: "read", label: "Read this many pages" },
            { value: "streak", label: "Read every day for a streak" }
          ]
        : [
            { value: "reach", label: "Get to a page in this book" },
            { value: "read", label: "Read this many pages" },
            { value: "finish", label: "Finish the book" },
            { value: "streak", label: "Read every day for a streak" }
          ],
    [reward.scope]
  );

  if (reward.status !== "active") return null;

  return (
    <div className="reward-edit">
      <div className="reward-actions">
        <button
          type="button"
          className="btn secondary"
          aria-label={(open ? "Close " : "Edit ") + rewardDisplayName(reward.face_value, reward.reward_type)}
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Edit"}
        </button>
      </div>
      {open && (
        <>
        <form action={updateReward} className="stack" onSubmit={() => setShownError("")}>
          <input type="hidden" name="reward_id" value={reward.id} />
          {error && <input type="hidden" name="clear_error" value="1" />}
          <label>
            To earn it
            <select name="goal" value={goal} onChange={(e) => setGoal(e.target.value)}>
              {goals.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          {goal !== "finish" && (
            <label>
              {goal === "reach" ? "Get to this page" : goal === "streak" ? "Pages each day" : "How many pages"}
              <input name="pages" type="number" min="1" max={MAX_GOAL_PAGES} step="1" defaultValue={defaults.pages ?? reward.pages ?? 10} required />
              <span className="muted" style={{ display: "block", marginTop: "0.25rem" }}>{GOAL_PAGES_NOTE}</span>
            </label>
          )}
          {goal === "streak" && (
            <label>
              Days in a row
              <input name="days" type="number" min="1" max="3650" step="1" defaultValue={defaults.days ?? reward.days ?? 3} required />
            </label>
          )}
          {reward.reward_type === "gift_card" ? (
            <label>
              Loot
              <select name="curated_id" value={cardId} onChange={(e) => setCardId(e.target.value)} required={!reward.product_id}>
                {!reward.product_id && <option value="">Choose loot</option>}
                {GIFT_OPTIONS.map((item) => {
                  // P593: display only, same fee label as the new-reward form (P587).
                  const feePct = Math.round((markup - 1) * 1000) / 10;
                  return (
                    <option key={item.id} value={item.id}>{item.label} (+{feePct}% fee)</option>
                  );
                })}
              </select>
            </label>
          ) : (
            <label>
              Value the kid sees
              <input name="face_value" maxLength={60} defaultValue={defaults.face != null ? rewardDisplayName(defaults.face, reward.reward_type) : rewardDisplayName(reward.face_value, reward.reward_type)} required />
            </label>
          )}
          {reward.reward_type === "gift_card" && (
            <input type="hidden" name="face_value" value={cardLabel} />
          )}
          {shownError && <p className="warning" role="alert">{shownError}</p>}
          <SubmitButton>Save changes</SubmitButton>
          <p className="muted">Book and scope stay as they are. Cost stays the same unless you change the loot.</p>
        </form>
        <form action={removeReward} onSubmit={(e) => {
          if (!confirm("Remove this reward?")) e.preventDefault();
        }}>
          <input type="hidden" name="reward_id" value={reward.id} />
          <SubmitButton className="btn secondary" pendingLabel="Removing…" aria-label={"Remove " + rewardDisplayName(reward.face_value, reward.reward_type)}>Remove</SubmitButton>
        </form>
        </>
      )}
    </div>
  );
}
