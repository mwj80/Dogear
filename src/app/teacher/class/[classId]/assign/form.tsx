"use client";

import { useState } from "react";
import { GOAL_PAGES_NOTE } from "@/lib/goal-pages";
import { createAssignment } from "../../../actions";
import { SubmitButton } from "../../../../submit-button";

export function AssignForm({
  classId,
  books,
  gutenbergHits = []
}: {
  classId: string;
  books: { id: string; title: string }[];
  gutenbergHits?: { gutenbergId: number; title: string; author: string }[];
}) {
  const [goal, setGoal] = useState("finish");
  const [added, setAdded] = useState<string | null>(null);

  async function handleSubmit(formData: FormData) {
    const title = await createAssignment(formData);
    setAdded(title);
    const form = document.querySelector("form");
    if (form instanceof HTMLFormElement) form.reset();
    setGoal("finish");
  }

  return (
    <>
      {added && (
        <div className="banner unlocked">
          Assignment {added} Added.
        </div>
      )}
      <form action={handleSubmit} className="stack">
        <input type="hidden" name="class_id" value={classId} />
        <label>
          Assignment title
          <input name="title" required maxLength={60} />
        </label>
        <label>
          Book
          <select name="book_id" required>
            {books.map((book) => (
              <option key={book.id} value={book.id}>
                {book.title}
              </option>
            ))}
            {gutenbergHits.length > 0 && (
              <optgroup label="From Project Gutenberg (added to LitLoot when you assign)">
                {gutenbergHits.map((hit) => (
                  <option key={hit.gutenbergId} value={`gb:${hit.gutenbergId}`}>
                    {hit.title}{hit.author ? ` — ${hit.author}` : ""}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <label>
          Goal
          <select name="goal" value={goal} onChange={(e) => setGoal(e.target.value)}>
            <option value="finish">Finish the book</option>
            <option value="pages">Read N pages</option>
          </select>
        </label>
        {goal === "pages" && (
          <label>
            Goal pages
            <input name="pages" type="number" min="1" step="1" defaultValue="20" required />
            <span className="muted" style={{ display: "block", marginTop: "0.25rem" }}>{GOAL_PAGES_NOTE}</span>
          </label>
        )}
        <label>
          Due date
          <input name="due_date" type="date" />
        </label>
        <SubmitButton>Assign</SubmitButton>
      </form>
    </>
  );
}
