"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { createFinishReward } from "./actions";
import { SubmitButton } from "../submit-button";
import { GIFT_OPTIONS } from "@/lib/curated-rewards";
import { GOAL_PAGES_NOTE } from "@/lib/goal-pages";

type Kid = { id: string; display_name: string };
type Book = { id: string; title: string };

export default function RewardForm({ kids, books, shelves = {}, markup = 1.2, availableCents = 0, allocatedCents = 0 }: { kids: Kid[]; books: Book[]; shelves?: Record<string, Book[]>; markup?: number; availableCents?: number; allocatedCents?: number }) {
  const [scope, setScope] = useState("book");
  const [goal, setGoal] = useState("reach");
  const [curatedId, setCuratedId] = useState("amazon-5");
  const [childId, setChildId] = useState(kids[0]?.id ?? "");
  const shelf = shelves[childId] ?? [];
  const shelfEmpty = scope === "book" && shelf.length === 0;

  const goals = useMemo(
    () =>
      scope === "any"
        ? [
            { value: "read", label: "Read N pages" },
            { value: "streak", label: "Daily streak" }
          ]
        : [
            { value: "reach", label: "Reach a page" },
            { value: "read", label: "Read N pages" },
            { value: "finish", label: "Finish the book" },
            { value: "streak", label: "Daily streak" }
          ],
    [scope]
  );

  function onScope(next: string) {
    setScope(next);
    if (next === "any" && (goal === "reach" || goal === "finish")) {
      setGoal("read");
    }
  }

  const showPages = goal !== "finish";
  const showDays = goal === "streak";
  const showBook = scope === "book";

  return (
    <form action={createFinishReward} className="stack">
      <label>
        Kid
        <select name="child_id" required value={childId} onChange={(e) => setChildId(e.target.value)}>
          {kids.map((kid) => (
            <option key={kid.id} value={kid.id}>
              {kid.display_name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Counts for
        <select name="scope" value={scope} onChange={(e) => onScope(e.target.value)}>
          <option value="book">This book</option>
          <option value="any">Any book</option>
        </select>
      </label>
      {showBook && (
        shelfEmpty ? (
          <p className="muted">Add a book to this kid first (Shop), or choose Any book.</p>
        ) : (
          <label>
            Book
            <select name="book_id" required>
              {shelf.map((book) => (
                <option key={book.id} value={book.id}>
                  {book.title}
                </option>
              ))}
            </select>
          </label>
        )
      )}
      <label>
        When
        <select name="goal" value={goal} onChange={(e) => setGoal(e.target.value)}>
          {goals.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {showPages && (
        <label>
          {goal === "reach"
            ? "Goal page to reach"
            : goal === "streak"
              ? "Goal pages per day"
              : "Goal pages to read"}
          <input name="pages" type="number" min="1" step="1" defaultValue="10" required />
          <span className="muted" style={{ display: "block", marginTop: "0.25rem" }}>{GOAL_PAGES_NOTE}</span>
        </label>
      )}
      {showDays && (
        <label>
          Days in a row
          <input name="days" type="number" min="1" step="1" defaultValue="3" required />
        </label>
      )}
      <label>
        Reward
        <select name="curated_id" value={curatedId} onChange={(e) => setCuratedId(e.target.value)} required>
          {GIFT_OPTIONS.map((item) => {
            const fee = (item.amount * (markup - 1)).toFixed(2);
            return (
              <option key={item.id} value={item.id}>
                {item.label} (+${fee} markup)
              </option>
            );
          })}
          <option value="custom">Custom (describe below)</option>
        </select>
      </label>
      {curatedId === "custom" && (
        <label>
          What the kid sees
          <input name="face_value" maxLength={60} placeholder="Movie night, extra screen time…" required />
        </label>
      )}
      <p className="muted" style={{ fontSize: "0.85rem", margin: "0.2rem 0 0.6rem" }}>
        {curatedId === "custom"
          ? "Custom rewards are noted only — no gift card is sent."
          : "The kid sees the selected gift card. A redemption link is created when the reward unlocks."}
      </p>
      {(() => {
        const option = GIFT_OPTIONS.find((item) => item.id === curatedId);
        const cost = curatedId === "custom" ? 0 : Math.round((option?.amount ?? 0) * markup * 100);
        const over = cost > 0 && availableCents - allocatedCents - cost < 0;
        return over ? (
          <p className="muted" style={{ color: "#b45309" }}>
            This costs more than the remaining balance. You can still save it; add funds before it unlocks.{" "}
            <Link href="/parent/funds">Add funds</Link>
          </p>
        ) : null;
      })()}
      <SubmitButton disabled={shelfEmpty}>Save reward</SubmitButton>
      <p>
        {GOAL_PAGES_NOTE} This book can reach a page, read N pages, finish, or keep a streak. Any book can read N pages or keep a streak (pages add across books). Gift-card cost is the face value plus the markup shown, taken from the available balance.
      </p>
    </form>
  );
}
