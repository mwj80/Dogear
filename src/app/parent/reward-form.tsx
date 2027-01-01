"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { createFinishReward } from "./actions";
import { SubmitButton } from "../submit-button";
import { GIFT_OPTIONS } from "@/lib/curated-rewards";
import { GOAL_PAGES_NOTE, MAX_GOAL_PAGES } from "@/lib/goal-pages";
import { moneyText } from "@/lib/book-pricing";
import type { RewardFormValues } from "@/lib/reward-form-state";

type Kid = { id: string; display_name: string };
type Book = { id: string; title: string };

export default function RewardForm({ kids, shelves = {}, markup = 1.2, availableCents = 0, allocatedCents = 0, error = "", defaults = {}, fromAssignment = false, assignmentPagesOverLimit = false }: { kids: Kid[]; books: Book[]; shelves?: Record<string, Book[]>; markup?: number; availableCents?: number; allocatedCents?: number; error?: string; defaults?: Partial<RewardFormValues>; fromAssignment?: boolean; assignmentPagesOverLimit?: boolean }) {
  // P99: after a failed save the page remounts this form (new key) with the parent's choices as defaults.
  const startKid = kids.some((k) => k.id === defaults.kid) ? (defaults.kid as string) : kids[0]?.id ?? "";
  const startScope = defaults.scope ?? "book";
  const startGoal = startScope === "any" && (defaults.goal === "reach" || defaults.goal === "finish") ? "read" : defaults.goal ?? (startScope === "any" ? "read" : "reach");
  const chosenGift = defaults.gift && (defaults.gift === "custom" || GIFT_OPTIONS.some((g) => g.id === defaults.gift)) ? defaults.gift : "";
  // P602: an assignment's "Add a reward" link fills in the kid, book and goal, but preselects no reward. The parent picks one.
  // A failed save still puts back the reward the parent chose.
  const startGift = chosenGift || (fromAssignment ? "" : "amazon-5");
  const [scope, setScope] = useState<string>(startScope);
  const [goal, setGoal] = useState<string>(startGoal);
  const [curatedId, setCuratedId] = useState<string>(startGift);
  const [childId, setChildId] = useState(startKid);
  const errorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Bring the message into view where Save is, and move focus to it so it is announced.
    if (error && errorRef.current) {
      errorRef.current.scrollIntoView({ block: "center" });
      errorRef.current.focus({ preventScroll: true });
    }
  }, [error]);
  const shelf = shelves[childId] ?? [];
  const shelfEmpty = scope === "book" && shelf.length === 0;
  // P591: never silently substitute a different book when the assigned book isn't on this kid's shelf.
  const assignedBookMissing =
    fromAssignment && childId === defaults.kid && !!defaults.book && !shelf.some((b) => b.id === defaults.book);

  const goals = useMemo(
    () =>
      scope === "any"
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
      <p className="section-head">Who</p>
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

      <p className="section-head">What they get</p>
      <label>
        Reward
        <select name="curated_id" value={curatedId} onChange={(e) => setCuratedId(e.target.value)} required>
          {startGift === "" && <option value="">Choose a reward</option>}
          {GIFT_OPTIONS.map((item) => {
            // P587: display only. The fee percent comes from the same markup the option already receives.
            const feePct = Math.round((markup - 1) * 1000) / 10;
            return (
              <option key={item.id} value={item.id}>
                {item.label} (+{feePct}% fee)
              </option>
            );
          })}
          <option value="custom">Custom reward (you provide it)</option>
        </select>
      </label>
      {curatedId === "custom" && (
        <label>
          What the kid sees
          <input name="face_value" maxLength={60} placeholder="Describe the reward…" defaultValue={defaults.face ?? ""} required />
        </label>
      )}
      {curatedId !== "" && (
      <p className="muted" style={{ fontSize: "0.85rem", margin: "0.2rem 0 0.6rem" }}>
        {curatedId === "custom"
          ? "Custom rewards are noted only — no loot is sent."
          : "The kid sees the selected loot (a digital gift card). A redemption link is created when the reward unlocks."}
      </p>
      )}
      {(() => {
        // P602: display only. Show the amount plus the fee before saving, using the same markup the saved cost uses.
        const option = GIFT_OPTIONS.find((item) => item.id === curatedId);
        if (!option) return null;
        const amountCents = Math.round(option.amount * 100);
        const cost = Math.round(option.amount * markup * 100);
        const fee = cost - amountCents;
        return (
          <p className="muted" data-reward-total="" style={{ fontSize: "0.9rem", margin: "0 0 0.6rem" }}>
            {option.label} + {moneyText(fee)} fee = {moneyText(cost)} from your balance
          </p>
        );
      })()}
      {(() => {
        const option = GIFT_OPTIONS.find((item) => item.id === curatedId);
        const cost = curatedId === "custom" ? 0 : Math.round((option?.amount ?? 0) * markup * 100);
        const left = availableCents - allocatedCents;
        const over = cost > 0 && left - cost < 0;
        // P318: say the numbers, so the note is not mistaken for a warning about the reward just saved (the form comes
        // back after "Reward added" with its first gift card pre-selected, and the saved reward is already set aside).
        // P443: a negative "balance not yet set aside" (active rewards already promise more than the balance) showed $0.00;
        // show it as -$5.00, like the parent dashboard does since P390. Amounts of zero or more are unchanged.
        const dollars = (cents: number) => moneyText(cents);
        return over ? (
          <p className="muted" style={{ color: "#b45309" }}>
            This costs more than the remaining balance. You can still save it; add funds before it unlocks. (This one: {dollars(cost)}.
            Balance not yet set aside for your other waiting rewards: {dollars(left)}.){" "}
            <Link href="/parent/funds">Add funds</Link>
          </p>
        ) : null;
      })()}

      <p className="section-head">What they must do</p>
      <label>
        Which books count
        <select name="scope" value={scope} onChange={(e) => onScope(e.target.value)}>
          <option value="book">One book</option>
          <option value="any">Any book</option>
        </select>
      </label>
      {showBook && (
        shelfEmpty ? (
          <p className="muted">Add a book to this kid first (<Link href="/parent/shop">Shop</Link>), or choose Any book.</p>
        ) : (
          <label>
            Book
            {assignedBookMissing && (
              <span className="muted" style={{ display: "block", marginBottom: "0.25rem" }}>
                The book for this assignment isn&apos;t on this kid&apos;s shelf yet. Choose another book, or choose Any book.
              </span>
            )}
            <select
              key={fromAssignment ? childId : undefined}
              name="book_id"
              required
              defaultValue={shelf.some((b) => b.id === defaults.book) ? defaults.book : assignedBookMissing ? "" : undefined}
            >
              {assignedBookMissing && <option value="" disabled>Choose a book</option>}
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
        To earn it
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
            ? "Get to this page"
            : goal === "streak"
              ? "Pages each day"
              : "How many pages"}
          <input name="pages" type="number" min="1" max={MAX_GOAL_PAGES} step="1" defaultValue={defaults.pages ?? "20"} required />
          {assignmentPagesOverLimit && (
            <span className="warning" style={{ display: "block", marginTop: "0.5rem" }}>
              This assignment asks for more than {MAX_GOAL_PAGES.toLocaleString("en-US")} goal pages, the most a reward can use. Enter a page goal.
            </span>
          )}
          <span className="muted" style={{ display: "block", marginTop: "0.25rem" }}>{GOAL_PAGES_NOTE}</span>
        </label>
      )}
      {showDays && (
        <label>
          Days in a row
          <input name="days" type="number" min="1" max="3650" step="1" defaultValue={defaults.days ?? "3"} required />
        </label>
      )}
      {error && (
        <div ref={errorRef} role="alert" tabIndex={-1} className="warning" data-reward-form-error="">
          {error}
        </div>
      )}
      <SubmitButton disabled={shelfEmpty}>Save reward</SubmitButton>
    </form>
  );
}
