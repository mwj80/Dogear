"use client";

import { useMemo, useState } from "react";
import { removeReward, updateReward } from "./actions";
import { SubmitButton } from "../submit-button";
import { CURATED_REWARDS, GIFT_OPTIONS } from "@/lib/curated-rewards";
import { GOAL_PAGES_NOTE, MAX_GOAL_PAGES } from "@/lib/goal-pages";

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

export default function RewardEditor({ reward, markup = 1.2 }: { reward: Reward; markup?: number }) {
  const [open, setOpen] = useState(false);
  const initialGoal =
    reward.criteria_type === "daily_streak"
      ? "streak"
      : reward.criteria_type === "finish_book"
        ? "finish"
        : reward.mode === "read" || reward.scope === "any"
          ? "read"
          : "reach";
  const [goal, setGoal] = useState(initialGoal);
  const currentCard = CURATED_REWARDS.find((item) => item.productId === reward.product_id && item.amount === reward.product_amount)?.id || "";
  const [cardId, setCardId] = useState(currentCard);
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
        <button type="button" className="btn secondary" onClick={() => setOpen((v) => !v)}>
          {open ? "Close" : "Edit"}
        </button>
      </div>
      {open && (
        <>
        <form action={updateReward} className="stack">
          <input type="hidden" name="reward_id" value={reward.id} />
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
              <input name="pages" type="number" min="1" max={MAX_GOAL_PAGES} step="1" defaultValue={reward.pages ?? 10} required />
              <span className="muted" style={{ display: "block", marginTop: "0.25rem" }}>{GOAL_PAGES_NOTE}</span>
            </label>
          )}
          {goal === "streak" && (
            <label>
              Days in a row
              <input name="days" type="number" min="1" step="1" defaultValue={reward.days ?? 3} required />
            </label>
          )}
          {reward.reward_type === "gift_card" ? (
            <label>
              Gift card
              <select name="curated_id" value={cardId} onChange={(e) => setCardId(e.target.value)} required={!reward.product_id}>
                {!reward.product_id && <option value="">Choose a gift card</option>}
                {GIFT_OPTIONS.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              Value the kid sees
              <input name="face_value" maxLength={60} defaultValue={reward.face_value} required />
            </label>
          )}
          {reward.reward_type === "gift_card" && (
            <input type="hidden" name="face_value" value={cardLabel} />
          )}
          <SubmitButton>Save changes</SubmitButton>
          <p className="muted">Book and scope stay as they are. Cost stays the same unless you change the gift card.</p>
        </form>
        <form action={removeReward} onSubmit={(e) => {
          if (!confirm("Remove this reward?")) e.preventDefault();
        }}>
          <input type="hidden" name="reward_id" value={reward.id} />
          <button type="submit" className="btn secondary">Remove</button>
        </form>
        </>
      )}
    </div>
  );
}
